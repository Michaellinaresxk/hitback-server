const GameSessionService = require('../../services/GameSessionService');

const HOLDER = 'player_1';
const TARGET = 'player_2';
const OTHER = 'player_3';

describe('Streaming Reaction Cards', () => {
  let service;
  let session;

  const draw = (cardType) => {
    session.backstageCard = { playerId: HOLDER, cardType, position: 3, cityId: null };
  };
  const use = (cardType, targetPlayerId = null) => {
    draw(cardType);
    return service.applyReactionCard(session.id, { sourcePlayerId: HOLDER, cardType, targetPlayerId });
  };
  const scores = () => session.players.map((p) => p.score);
  const setScores = (...values) => values.forEach((value, i) => { session.players[i].score = value; });
  const win = (winnerId) => service.revealAnswer(session.id, winnerId, {}, {});
  const startRound = async () => {
    await service.nextRound(session.id);
    if (session.currentRound.status === 'betting') service.startRound(session.id);
  };
  const canAnswer = () => session.players
    .filter((p) => service._getRevealEligibility(session, p.id).eligible)
    .map((p) => p.id);

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    service = new GameSessionService({
      trackService: {
        tracks: [],
        getRandomTrack: async () => ({ id: `t-${Math.random()}`, title: 'Song', artist: 'Artist', previewUrl: 'https://example.test/a.mp3' }),
      },
      questionService: {
        generateQuestion: () => ({ type: 'song', question: 'Name it', answer: 'Song', acceptableAnswers: ['Song'], points: 1, hints: [] }),
      },
    });
    const created = service.createSession({
      players: ['Ada', 'Lin', 'Nia'], genres: ['ANY'], decades: ['ANY'], playMode: 'digital', hypeEnabled: true, gmPlayerId: HOLDER,
    });
    session = service.sessions.get(created.session.id);
    service.startGame(session.id);
    // Round 1 goes to the target and round 2 to the holder, as in a real landing.
    await startRound();
    win(TARGET);
    await startRound();
    win(HOLDER);
  });

  afterEach(() => jest.restoreAllMocks());

  test('SOLD_OUT gives the holder 1 point', () => {
    use('SOLD_OUT');
    expect(scores()).toEqual([2, 1, 0]);
  });

  test.each(['BAD_REVIEW', 'MANAGEMENT_FEE'])('%s takes 1 point from the holder, never below 0', (card) => {
    use(card);
    expect(scores()).toEqual([0, 1, 0]);
    use(card);
    expect(scores()).toEqual([0, 1, 0]);
  });

  test('ROYALTIES steals from the leader, and does nothing when the holder leads', () => {
    setScores(1, 4, 0);
    expect(use('ROYALTIES').event).toMatchObject({ leaderId: TARGET, amount: 1 });
    expect(scores()).toEqual([2, 3, 0]);
    setScores(5, 4, 0);
    expect(use('ROYALTIES').event).toMatchObject({ noEffect: true });
    expect(scores()).toEqual([5, 4, 0]);
  });

  test('COPYRIGHTS moves the points of the last round somebody else won to the holder', () => {
    session.history.find((entry) => entry.winner === TARGET).pointsAwarded = 3;
    setScores(1, 3, 0);
    expect(use('COPYRIGHTS', OTHER).event).toMatchObject({ targetPlayerId: TARGET, deduction: 3 });
    expect(scores()).toEqual([4, 0, 0]);
  });

  test('COPYRIGHTS has no effect when nobody else has scored', () => {
    session.history = session.history.filter((entry) => entry.winner !== TARGET);
    expect(use('COPYRIGHTS').event).toMatchObject({ noEffect: true, deduction: 0 });
    expect(scores()).toEqual([1, 1, 0]);
  });

  test('CHARITY_SHOW moves 1 point from the leader to the last player', () => {
    setScores(2, 5, 0);
    expect(use('CHARITY_SHOW').event).toMatchObject({ leaderId: TARGET, recipientId: OTHER });
    expect(scores()).toEqual([2, 4, 1]);
  });

  test('MUTE blocks the holder for one round', async () => {
    use('MUTE');
    await startRound();
    expect(canAnswer()).toEqual([TARGET, OTHER]);
    win(null);
    await startRound();
    expect(canAnswer()).toEqual([HOLDER, TARGET, OTHER]);
  });

  test('ARTIST_HOLD blocks the leader for two rounds', async () => {
    setScores(1, 4, 0);
    use('ARTIST_HOLD');
    for (let i = 0; i < 2; i++) {
      await startRound();
      expect(canAnswer()).toEqual([HOLDER, OTHER]);
      win(null);
    }
    await startRound();
    expect(canAnswer()).toEqual([HOLDER, TARGET, OTHER]);
  });

  test.each([['STOP_BLAST', null, [HOLDER]], ['DUEL', TARGET, [HOLDER, TARGET]]])(
    '%s limits who answers the next round', async (card, target, allowed) => {
      expect(use(card, target).success).toBe(true);
      await startRound();
      expect(canAnswer()).toEqual(allowed);
      win(null);
      await startRound();
      expect(canAnswer()).toEqual([HOLDER, TARGET, OTHER]);
    });

  // No modifiers are sent by the client: the server derives them from the card.
  test.each([['ALLIANCE', [2, 2, 0]], ['FEATURING', [2, 2, 0]], ['RECORD_DEAL', [2, 2, 0]]])(
    '%s also pays the holder when the chosen player wins', async (card, expected) => {
      expect(use(card, TARGET).success).toBe(true);
      await startRound();
      win(TARGET);
      expect(scores()).toEqual(expected);
    });

  test('FEATURING only pays the holder, once, and waits until the chosen player wins', async () => {
    const featuring = () => session.activeEffects.find((e) => e.type === 'FEATURING').status;
    use('FEATURING', TARGET);

    await startRound();
    // An older app may still send the chosen player as partner: it is ignored.
    expect(service.revealAnswer(session.id, HOLDER, {}, { featuringPartnerId: TARGET }).success).toBe(true);
    expect(scores()).toEqual([2, 1, 0]);
    expect(featuring()).toBe('active');

    await startRound();
    win(TARGET);
    expect(scores()).toEqual([3, 2, 0]);
    expect(featuring()).toBe('consumed');

    await startRound();
    win(TARGET);
    expect(scores()).toEqual([3, 3, 0]);
  });

  test.each(['FEATURING', 'ALLIANCE', 'DUEL', 'RECORD_DEAL'])('%s needs a target and keeps the card without it', (card) => {
    expect(use(card)).toMatchObject({ success: false });
    expect(session.backstageCard).toMatchObject({ cardType: card });
  });

  test.each(['FEATURING', 'ALLIANCE', 'DUEL', 'RECORD_DEAL'])(
    '%s picks a partner by itself if the next round starts first', async (card) => {
      draw(card);
      await startRound();
      const event = session.history.filter((e) => e.type === 'REACTION_CARD').pop();
      expect(event).toMatchObject({ cardType: card, automatic: true });
      expect([TARGET, OTHER]).toContain(event.targetPlayerId);
      expect(session.backstageCard).toBeNull();
    });

  test.each(['STOP_BLAST', 'DUEL', 'FEATURING', 'RECORD_DEAL', 'ALLIANCE'])(
    '%s is spent without effect when it is already running', (card) => {
      expect(use(card, TARGET).event.noEffect).toBeUndefined();
      expect(use(card, OTHER).event).toMatchObject({ noEffect: true, reason: 'ALREADY_ACTIVE' });
      expect(session.backstageCard).toBeNull();
    });

  test('ALLIANCE is spent without effect when nobody is free to join', () => {
    session.alliances.push({ id: 'a', player1Id: TARGET, player2Id: OTHER, roundsLeft: 2, status: 'active' });
    expect(use('ALLIANCE', TARGET).event).toMatchObject({ noEffect: true, reason: 'ALREADY_ACTIVE' });
  });

  test('a card that runs by itself can win the game', async () => {
    session.config.targetScore = 2;
    draw('SOLD_OUT');
    expect(await service.nextRound(session.id)).toMatchObject({ success: true, gameOver: true });
  });

  test('a card can only be used once and only by its holder', () => {
    draw('SOLD_OUT');
    expect(service.applyReactionCard(session.id, { sourcePlayerId: TARGET, cardType: 'SOLD_OUT' }).success).toBe(false);
    expect(service.applyReactionCard(session.id, { sourcePlayerId: HOLDER, cardType: 'SOLD_OUT' }).success).toBe(true);
    expect(service.applyReactionCard(session.id, { sourcePlayerId: HOLDER, cardType: 'SOLD_OUT' }).success).toBe(false);
  });
});
