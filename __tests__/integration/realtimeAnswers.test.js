const http = require('http');
const { io: connect } = require('socket.io-client');
const { createRealtimeServer } = require('../../realtime');
const { gameService } = require('../../routes/gameSession');
const PowerCardService = require('../../services/PowerCardService');

const CORRECT = 'Test Track';

describe('Realtime player actions', () => {
  let realtime;
  let url;
  let sessionId;
  let gm;
  let player;
  let gmJoin;

  const call = (socket, event, payload = {}) =>
    new Promise((resolve, reject) => {
      socket.timeout(2000).emit(event, payload, (err, ack) => (err ? reject(err) : resolve(ack)));
    });

  const openSocket = () => {
    const socket = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false });
    socket.results = [];
    socket.on('room:state', (m) => { socket.state = m.state || m.publicState; });
    socket.on('round:answer_result', (m) => { socket.results.push(m); });
    return socket;
  };

  const answer = (socket, isCorrect) => {
    const { options } = gameService.sessions.get(sessionId).currentRound.question;
    const option = options.find((o) => (o.text === CORRECT) === isCorrect);
    return call(socket, 'player:answer', {
      optionId: option.id,
      ...(socket === gm ? { playerId: 'player_1' } : {}),
    });
  };
  // Broadcasts sent before an ack on the same socket have already arrived once it resolves.
  const settle = (socket) => call(socket, 'room:sync');

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(gameService, 'initialize').mockResolvedValue();
    jest.spyOn(gameService, 'persistSession').mockResolvedValue();
    gameService.trackService = {
      tracks: [{ title: CORRECT }, { title: 'Other 1' }, { title: 'Other 2' }],
      getRandomTrack: async () => ({
        id: `track-${Math.random()}`, title: CORRECT, artist: 'Artist', previewUrl: 'https://example.test/a.mp3',
      }),
    };
    gameService.questionService = {
      generateQuestion: () => ({
        type: 'song', question: 'Name this song', answer: CORRECT, acceptableAnswers: [CORRECT], points: 1, hints: [],
      }),
    };

    const httpServer = http.createServer();
    realtime = createRealtimeServer({ httpServer, corsOrigin: '*' });
    await new Promise((resolve) => { httpServer.listen(0, resolve); });
    url = `http://localhost:${httpServer.address().port}`;

    const created = gameService.createSession({
      players: ['Mike', 'Pepe'], genres: ['ANY'], decades: ['ANY'], playMode: 'digital', hypeEnabled: true, gmPlayerId: 'player_1',
    });
    sessionId = created.session.id;
    const { roomCode } = realtime.roomRepository.createRoomCode();
    gmJoin = { sessionId, roomCode, role: 'gm', token: created.capabilityToken };

    gm = openSocket();
    await call(gm, 'room:join', gmJoin);
    player = openSocket();
    await call(player, 'room:join', { roomCode, role: 'player', playerId: 'player_2' });
    await call(gm, 'gm:start_game');
    await call(gm, 'gm:next_round');
  });

  afterEach(async () => {
    gm.disconnect();
    player.disconnect();
    await new Promise((resolve) => { realtime.io.close(resolve); });
    await realtime.roomRepository.persistence.pool.end();
    gameService.deleteSession(sessionId);
    PowerCardService.clearAll();
    jest.restoreAllMocks();
  });

  test.each([true, false])('keeps the round open for the GM after the first answer (correct: %s)', async (isCorrect) => {
    const states = [];
    gm.on('room:state', (m) => states.push(m.state || m.publicState));
    const ack = await answer(player, isCorrect);
    await settle(gm);

    expect(ack).toMatchObject({ success: true, roundResolved: false });
    expect(states.length).toBeGreaterThan(1);
    states.forEach((state) => {
      expect(state.status).toBe('playing');
      expect(state.currentRound.question.options).toHaveLength(3);
      expect(state.currentRound.answers).toHaveProperty('player_2');
    });
  });

  test('does not leak the first answer to the other players', async () => {
    await answer(player, true);
    await settle(gm);

    expect(gm.results).toHaveLength(1);
    expect(gm.results[0]).toMatchObject({ playerId: 'player_2', roundResolved: false, answers: [] });
    expect(gm.results[0]).not.toHaveProperty('correct');
    expect(gm.results[0]).not.toHaveProperty('optionId');
  });

  test('awards the first correct answer and opens the city when the last one fails', async () => {
    await answer(player, true);
    const ack = await answer(gm, false);
    await settle(gm);

    expect(ack).toMatchObject({ success: true, roundResolved: true, winnerId: 'player_2', pointsAwarded: 1 });
    expect(gm.state).toMatchObject({
      status: 'playing', currentRound: null, pendingCityDecision: { playerId: 'player_2', position: 1 },
    });
    expect(gameService.persistSession).toHaveBeenCalledWith(sessionId);
  });

  test('when several are right the first one wins, and every screen gets both times', async () => {
    gameService.sessions.get(sessionId).currentRound.startedAt = new Date(Date.now() - 2000).toISOString();
    // A slow save of the first answer must not count against the second player.
    gameService.persistSession.mockImplementationOnce(() => new Promise((resolve) => { setTimeout(resolve, 400); }));
    const firstAck = answer(player, true);
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    await answer(gm, true);
    await firstAck;
    await settle(player);

    const { winnerId, answers } = player.results.at(-1);
    expect(winnerId).toBe('player_2');
    expect(answers.map((a) => [a.playerId, a.isCorrect])).toEqual([['player_2', true], ['player_1', true]]);
    expect(answers[0].elapsedMs).toBeGreaterThanOrEqual(2000);
    expect(answers[1].elapsedMs - answers[0].elapsedMs).toBe(answers[1].atMs - answers[0].atMs);
    expect(answers[1].atMs - answers[0].atMs).toBeGreaterThan(0);
    expect(answers[1].atMs - answers[0].atMs).toBeLessThan(300);
  });

  test('closing the round early keeps the right answer already given and tells every screen', async () => {
    await answer(player, true);
    expect((await call(gm, 'gm:resolve', { winnerId: null })).success).toBe(true);
    await settle(player);
    expect(player.results.at(-1)).toMatchObject({
      roundResolved: true, winnerId: 'player_2', pointsAwarded: 1,
      solution: { answer: CORRECT, title: CORRECT, artist: 'Artist' },
    });
  });

  test('a spoken round tells every screen who won', async () => {
    await call(gm, 'gm:resolve', { winnerId: 'player_1' });
    await settle(player);
    expect(player.results.at(-1)).toMatchObject({ roundResolved: true, winnerId: 'player_1', answers: [] });
  });

  test('lets the GM continue when everybody fails', async () => {
    await answer(player, false);
    const ack = await answer(gm, false);
    expect(ack).toMatchObject({ roundResolved: true, winnerId: null });

    expect((await call(gm, 'gm:next_round')).success).toBe(true);
    await settle(gm);
    expect(gm.state.currentRound).toMatchObject({ roundNumber: 2, status: 'betting' });
  });

  test('does not wait for a frozen player', async () => {
    gameService.sessions.get(sessionId).activeEffects.push({
      type: 'FREEZE', status: 'active', targetPlayerIds: ['player_1'], roundsLeft: 1,
    });
    expect(await answer(gm, true)).toMatchObject({ success: false });
    expect(await answer(player, true)).toMatchObject({ roundResolved: true, winnerId: 'player_2' });
  });

  test('keeps receiving results after a rejoin', async () => {
    gm.disconnect();
    gm = openSocket();
    await call(gm, 'room:rejoin', gmJoin);
    await answer(player, true);
    await settle(gm);
    expect(gm.results).toHaveLength(1);
  });

  // Player 2 wins the round while standing one stop before `position`.
  const landPlayer2At = async (position, { deck } = {}) => {
    const session = gameService.sessions.get(sessionId);
    session.players[1].boardPosition = position - 1;
    if (deck) session.backstageDeck = [...deck];
    await answer(player, true);
    await answer(gm, false);
    await settle(player);
  };

  describe('city decision is optional', () => {
    const decide = (socket, payload) => call(socket, 'gm:city_decision', { position: 1, ...payload });

    test('the player who landed can skip it from their phone', async () => {
      await landPlayer2At(1);
      const ack = await decide(player, { playerId: 'player_2', choice: 'skip' });
      await settle(gm);
      expect(ack).toMatchObject({ success: true, result: { result: { choice: 'skip', fansAwarded: 0, hype: 0 } } });
      expect(gm.state.pendingCityDecision).toBeNull();
      expect(gm.state.players[1]).toMatchObject({ score: 1, hype: 0 });
    });

    test('a player cannot decide for somebody else', async () => {
      await landPlayer2At(1);
      const state = gameService.sessions.get(sessionId);
      state.pendingCityDecision = { playerId: 'player_1', position: 1 };
      expect(await decide(player, { playerId: 'player_1', choice: 'teaser' })).toMatchObject({ success: false });
      expect(state.players[0].hype).toBe(0);
    });

    test('the GM can continue without waiting for it', async () => {
      await landPlayer2At(1);
      expect((await call(gm, 'gm:next_round')).success).toBe(true);
      await settle(gm);
      expect(gm.state).toMatchObject({ pendingCityDecision: null, currentRound: { status: 'betting' } });
    });
  });

  describe('backstage cards', () => {
    test.each([[1, false], [2, false], [3, true], [4, false], [6, true], [18, true], [19, false]])(
      'stop %i gives a card: %s', async (position, hasCard) => {
        await landPlayer2At(position);
        expect(Boolean(player.state.backstageCard)).toBe(hasCard);
        expect(Boolean(player.state.pendingCityDecision)).toBe(!hasCard);
      });

    test('the winner uses the card from their phone and every screen gets the result', async () => {
      await landPlayer2At(3, { deck: ['SOLD_OUT'] });
      expect(gm.state.backstageCard).toMatchObject({ playerId: 'player_2', cardType: 'SOLD_OUT' });

      expect(await call(player, 'gm:reaction_use', { sourcePlayerId: 'player_2', cardType: 'SOLD_OUT' }))
        .toMatchObject({ success: true });
      await settle(gm);
      expect(gm.state.backstageCard).toBeNull();
      expect(gm.state.lastReaction).toMatchObject({ cardType: 'SOLD_OUT', sourcePlayerId: 'player_2', delta: 1 });
      expect(gm.state.players[1].score).toBe(2);
    });

    test('a card nobody continued runs when the GM moves on, and the screens show it', async () => {
      await landPlayer2At(3, { deck: ['SOLD_OUT'] });
      await call(gm, 'gm:next_round');
      await settle(gm);
      expect(gm.state.backstageCard).toBeNull();
      expect(gm.state.lastReaction).toMatchObject({ cardType: 'SOLD_OUT', automatic: true });
      expect(gm.state.players[1].score).toBe(2);

      await call(gm, 'gm:start_round');
      await call(gm, 'gm:resolve', { winnerId: null });
      await settle(gm);
      expect(gm.state.lastReaction).toBeNull();
    });

    test('a player cannot run a card that is not theirs', async () => {
      await landPlayer2At(3, { deck: ['SOLD_OUT'] });
      const session = gameService.sessions.get(sessionId);
      session.backstageCard.playerId = 'player_1';
      expect(await call(player, 'gm:reaction_use', { sourcePlayerId: 'player_1', cardType: 'SOLD_OUT' }))
        .toMatchObject({ success: false });
      expect(session.backstageCard).not.toBeNull();
    });

    test('MUTE freezes the holder in the next round only and the state says so', async () => {
      await landPlayer2At(3, { deck: ['MUTE'] });
      await call(player, 'gm:reaction_use', { cardType: 'MUTE' });
      await call(gm, 'gm:next_round');
      await call(gm, 'gm:start_round');
      await settle(gm);
      expect(gm.state.lastReaction).toBeNull();
      expect(gm.state.players[1].effects).toMatchObject({ isFrozen: true, frozenRoundsLeft: 1 });
      expect(await answer(player, true)).toMatchObject({ success: false });
      expect(await answer(gm, false)).toMatchObject({ roundResolved: true });

      await call(gm, 'gm:next_round');
      await settle(gm);
      expect(gm.state.players[1].effects.isFrozen).toBe(false);
    });
  });

  describe('another game in the same room', () => {
    const openTv = async () => {
      const tv = openSocket();
      await call(tv, 'room:join', { roomCode: gmJoin.roomCode, role: 'display' });
      return tv;
    };
    const finish = () => {
      const session = gameService.sessions.get(sessionId);
      session.status = 'finished';
      session.players[1].score = 30;
    };
    const playAgain = (socket = gm, token = gmJoin.token) => call(socket, 'gm:play_again', { token });

    test('moves the TV and the phones to a new game with the same players, from zero', async () => {
      const tv = await openTv();
      finish();
      const previousId = sessionId;
      const ack = await playAgain();
      expect(ack).toMatchObject({ success: true, capabilityToken: expect.any(String) });
      expect(ack.sessionId).not.toBe(previousId);
      sessionId = ack.sessionId;

      await settle(tv);
      await settle(player);
      for (const socket of [tv, player]) {
        expect(socket.state).toMatchObject({ sessionId, status: 'playing', round: 0, roomCode: gmJoin.roomCode, gmPlayerId: 'player_1' });
        expect(socket.state.players.map((p) => [p.name, p.score, p.connected])).toEqual([['Mike', 0, true], ['Pepe', 0, true]]);
      }
      expect(gameService.sessions.get(sessionId).config.genres).toEqual(['ANY']);
      expect(realtime.sessionGateway.verifyGmToken(sessionId, ack.capabilityToken)).toBe(true);
      tv.disconnect();
      gameService.deleteSession(previousId);
    });

    test('phones that stayed connected decide their city in the new game', async () => {
      finish();
      const previousId = sessionId;
      sessionId = (await playAgain()).sessionId;
      await call(gm, 'gm:next_round');
      await landPlayer2At(1);
      expect(await call(player, 'gm:city_decision', { position: 1, choice: 'teaser' })).toMatchObject({ success: true });
      expect(gameService.sessions.get(sessionId).players[1].hype).toBe(1);
      expect(gameService.sessions.get(previousId).players[1].hype).toBe(0);
      gameService.deleteSession(previousId);
    });

    test('a phone that reconnects with the old game lands in the new one', async () => {
      const phone = openSocket();
      await call(gm, 'gm:release_player', { playerId: 'player_2' });
      const { issuedToken } = await call(phone, 'room:join', { roomCode: gmJoin.roomCode, role: 'player', playerId: 'player_2' });
      phone.disconnect();
      finish();
      const previousId = sessionId;
      sessionId = (await playAgain()).sessionId;
      const back = openSocket();
      const ack = await call(back, 'room:rejoin', {
        roomCode: gmJoin.roomCode, sessionId: previousId, role: 'player', playerId: 'player_2', token: issuedToken,
      });
      expect(ack).toMatchObject({ success: true, sessionId, state: { sessionId, status: 'playing' } });
      back.disconnect();
      gameService.deleteSession(previousId);
    });

    test('needs a finished game, the GM and their token, and starts only once', async () => {
      expect(await playAgain()).toMatchObject({ success: false });
      finish();
      expect(await playAgain(player)).toMatchObject({ success: false });
      expect(await playAgain(gm, null)).toMatchObject({ success: false });
      const previousId = sessionId;
      const acks = await Promise.all([playAgain(), playAgain()]);
      expect(acks.filter((ack) => ack.success)).toHaveLength(1);
      sessionId = acks.find((ack) => ack.success).sessionId;
      gameService.deleteSession(previousId);
    });

    test('keeps the finished game when the new one cannot be saved', async () => {
      finish();
      const before = gameService.sessions.size;
      gameService.persistSession.mockRejectedValueOnce(new Error('db down'));
      expect(await playAgain()).toMatchObject({ success: false });
      expect(gameService.sessions.size).toBe(before);
      expect(realtime.roomRepository.getByRoomCode(gmJoin.roomCode).sessionId).toBe(sessionId);
    });

    test('only the GM sends the TV back to a new room', async () => {
      const tv = await openTv();
      const closed = [];
      tv.on('room:closed', (m) => closed.push(m.roomCode));
      expect(await call(player, 'gm:close_room')).toMatchObject({ success: false });
      expect(await call(gm, 'gm:close_room')).toMatchObject({ success: true });
      await settle(tv);
      expect(closed).toEqual([gmJoin.roomCode]);
      tv.disconnect();
    });
  });

  test('the TV follows the language of the GM app', async () => {
    await call(gm, 'room:rejoin', { ...gmJoin, language: 'pl' });
    await settle(player);
    expect(player.state.language).toBe('pl');
    expect(await call(gm, 'gm:set_language', { language: 'en' })).toMatchObject({ success: true });
    await settle(player);
    expect(player.state.language).toBe('en');
    expect(await call(gm, 'gm:set_language', { language: 'xx' })).toMatchObject({ success: false });
    expect(await call(player, 'gm:set_language', { language: 'es' })).toMatchObject({ success: false });
    await settle(player);
    expect(player.state.language).toBe('en');
  });

  test('each phone bets only for its own player', async () => {
    await answer(player, false);
    await answer(gm, false);
    await call(gm, 'gm:next_round');
    expect(await call(player, 'player:bet', { tokenValue: 2, playerId: 'player_1' })).toMatchObject({ success: true });
    await settle(gm);
    expect(Object.keys(gm.state.currentRound.bets)).toEqual(['player_2']);
    expect(gm.state.players.map((p) => p.availableTokens)).toEqual([[1, 2, 3], [1, 3]]);
    expect((await call(gm, 'gm:start_round')).success).toBe(true);
  });
});
