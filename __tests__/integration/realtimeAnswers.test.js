const http = require('http');
const { io: connect } = require('socket.io-client');
const { createRealtimeServer } = require('../../realtime');
const { gameService } = require('../../routes/gameSession');
const PowerCardService = require('../../services/PowerCardService');

const CORRECT = 'Test Track';

describe('Realtime player answers', () => {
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
});
