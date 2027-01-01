const request = require('supertest');
const app = require('../../server');
const gameSessionRouter = require('../../routes/gameSession');
const tracksV2Router = require('../../routes/tracksV2');
const PowerCardService = require('../../services/PowerCardService');
const GameSessionPersistence = require('../../services/GameSessionPersistence');

const createWorldTourRoutes = (players) =>
  Object.fromEntries(
    players.map((_, playerIndex) => [
      `player_${playerIndex + 1}`,
      Array.from({ length: 22 }, (_, position) => ({
        position,
        cityId: `city_${playerIndex}_${position}`,
        emoji: '🎵',
        tileType: 'concert',
        act:
          position <= 5
            ? 'act1_underground'
            : position <= 10
              ? 'act2_theBuzz'
              : position <= 15
                ? 'act3_goingGlobal'
                : 'act4_headliner',
        isStart: position === 0,
        isFinish: position === 21,
      })),
    ]),
  );

const sessionConfig = (players, overrides = {}) => ({
  players,
  playMode: 'physical',
  worldTourRoutes: createWorldTourRoutes(players),
  ...overrides,
});

describe('Expo HTTP contract', () => {
  let originalTrackService;
  let originalGenerateQuestion;
  let originalPersistence;
  let originalInitialized;
  let persistedSnapshots;
  let testPersistence;
  let sessionId;

  beforeAll(() => {
    originalTrackService = gameSessionRouter.gameService.trackService;
    originalGenerateQuestion = gameSessionRouter.gameService.questionService.generateQuestion;
    originalPersistence = gameSessionRouter.gameService.persistence;
    originalInitialized = gameSessionRouter.gameService.initialized;
    persistedSnapshots = new Map();
    testPersistence = {
      initialize: jest.fn(async () => {}),
      get: jest.fn(async (id) => persistedSnapshots.get(id) || null),
      findByCapabilityToken: jest.fn(async (token) => {
        const tokenHash =
          GameSessionPersistence.hashCapabilityToken(token);
        return (
          [...persistedSnapshots.values()].find(
            (session) => session.capabilityTokenHash === tokenHash,
          ) || null
        );
      }),
      count: jest.fn(async () => persistedSnapshots.size),
      save: jest.fn(async (session) => {
        const snapshot = { ...session };
        delete snapshot.capabilityToken;
        persistedSnapshots.set(session.id, JSON.parse(JSON.stringify(snapshot)));
      }),
      delete: jest.fn(async (id) => persistedSnapshots.delete(id)),
    };
    gameSessionRouter.gameService.persistence = testPersistence;
    gameSessionRouter.gameService.initialized = false;
    gameSessionRouter.gameService.trackService = {
      getRandomTrack: jest.fn(async ({ sessionId: currentSessionId }) => ({
        id: `${currentSessionId}-track`,
        title: 'Contract Track',
        artist: 'Test Artist',
        genre: 'ROCK',
        decade: '2000s',
        previewUrl: 'https://example.test/preview.mp3',
        audioSource: 'test',
      })),
    };
    gameSessionRouter.gameService.questionService.generateQuestion = jest.fn(() => ({
      type: 'song',
      question: 'Name the track',
      answer: 'Contract Track',
      points: 1,
      hints: [],
      icon: 'music',
    }));
  });

  beforeEach(() => {
    PowerCardService.clearAll();
  });

  const auth = (token) => ({ Authorization: `Bearer ${token}` });

  afterAll(() => {
    gameSessionRouter.gameService.trackService = originalTrackService;
    gameSessionRouter.gameService.questionService.generateQuestion = originalGenerateQuestion;
    gameSessionRouter.gameService.persistence = originalPersistence;
    gameSessionRouter.gameService.initialized = originalInitialized;
    return tracksV2Router.trackService.pool.end();
  });

  test('creates and starts a game, scans a card, bets, uses it, then reveals the round', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { targetScore: 30 }));

    expect(created.status).toBe(201);
    expect(created.body.session.config.targetScore).toBe(30);
    sessionId = created.body.session.id;
    const token = created.body.capabilityToken;
    expect(typeof token).toBe('string');
    expect(created.body.session.capabilityToken).toBeUndefined();

    const started = await request(app)
      .post(`/api/v2/game/session/${sessionId}/start`)
      .set(auth(token));
    expect(started.status).toBe(200);
    expect(started.body.success).toBe(true);

    const scanned = await request(app)
      .post('/api/cards/scan-qr')
      .send({
        qrCode: 'HITBACK_PC_power_replay_001',
        playerId: 'player_1',
        sessionId,
      })
      .set(auth(token));
    expect(scanned.status).toBe(200);
    expect(scanned.body.data.cardId).toBe('power_replay_001');

    const round = await request(app)
      .post(`/api/v2/game/session/${sessionId}/round`)
      .set(auth(token));
    expect(round.status).toBe(200);
    expect(round.body.round.gameMasterAnswer.correct).toBe('Contract Track');

    const bet = await request(app)
      .post(`/api/v2/game/session/${sessionId}/bet`)
      .set(auth(token))
      .send({ playerId: 'player_1', tokens: 1 });
    expect(bet.body.success).toBe(true);

    const activation = await request(app)
      .post(`/api/v2/game/session/${sessionId}/power`)
      .set(auth(token))
      .send({ playerId: 'player_1', cardId: 'power_replay_001' });
    expect(activation.status).toBe(200);
    expect(activation.body.effect).toBe('replay');

    const reveal = await request(app)
      .post(`/api/v2/game/session/${sessionId}/reveal`)
      .set(auth(token))
      .send({ winnerId: 'player_1' });
    expect(reveal.status).toBe(200);
    expect(reveal.body.results.pointsAwarded).toBe(4);
    expect(reveal.body.results.backstage).toBeNull();
    expect(reveal.body.session.backstageDeck).toBeUndefined();
    expect(reveal.body.players[0].score).toBe(4);
  });

  test('requires a matching session capability for game and private Power Card state', async () => {
    const first = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin']));
    const second = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Grace', 'Katherine']));
    const firstToken = first.body.capabilityToken;
    expect(firstToken).not.toBe(second.body.capabilityToken);
    const secondId = second.body.session.id;

    const anonymous = await request(app).get(
      `/api/v2/game/session/${first.body.session.id}`,
    );
    expect(anonymous.status).toBe(401);

    const headerIsNotAuthentication = await request(app)
      .get(`/api/v2/game/session/${first.body.session.id}`)
      .set('x-expo-token', 'present-but-not-a-credential')
      .set('Origin', 'https://client.expo.dev');
    expect(headerIsNotAuthentication.status).toBe(401);

    const crossed = await request(app)
      .get(`/api/v2/game/session/${secondId}`)
      .set(auth(firstToken));
    expect(crossed.status).toBe(401);

    const accepted = await request(app)
      .get(`/api/v2/game/session/${first.body.session.id}`)
      .set(auth(firstToken));
    expect(accepted.status).toBe(200);
    expect(accepted.body.session.capabilityToken).toBeUndefined();

    const anonymousScan = await request(app)
      .post('/api/cards/scan-qr')
      .send({
        qrCode: 'HITBACK_PC_power_replay_001',
        playerId: 'player_1',
        sessionId: first.body.session.id,
      });

    expect(anonymousScan.status).toBe(401);

    const crossedScan = await request(app)
      .post('/api/cards/scan-qr')
      .set(auth(firstToken))
      .send({
        qrCode: 'HITBACK_PC_power_replay_001',
        playerId: 'player_1',
        sessionId: secondId,
      });
    expect(crossedScan.status).toBe(401);

    const privateInventory = await request(app)
      .get('/api/cards/inventory/player_1')
      .query({ sessionId: first.body.session.id })
      .set(auth(firstToken));
    expect(privateInventory.status).toBe(200);

    const wrongPlayer = await request(app)
      .patch(`/api/v2/game/session/${first.body.session.id}/players/player_3/score`)
      .set(auth(firstToken))
      .send({ delta: 1, reason: 'REACTION_CARD' });
    expect(wrongPlayer.status).toBe(403);

    const invalidBatch = await request(app)
      .post(`/api/v2/game/session/${first.body.session.id}/score-settlement`)
      .set(auth(firstToken))
      .send({
        adjustments: [
          { playerId: 'player_1', delta: 2, reason: 'SOLD_OUT' },
          { playerId: 'player_3', delta: 1, reason: 'CHARITY_SHOW' },
        ],
      });
    expect(invalidBatch.status).toBe(400);
    expect(gameSessionRouter.gameService.sessions.get(first.body.session.id).players[0].score).toBe(0);

    const settledBatch = await request(app)
      .post(`/api/v2/game/session/${first.body.session.id}/score-settlement`)
      .set(auth(firstToken))
      .send({
        adjustments: [
          { playerId: 'player_1', delta: 2, reason: 'SOLD_OUT' },
          { playerId: 'player_2', delta: 3, reason: 'CHARITY_SHOW' },
        ],
      });
    expect(settledBatch.status).toBe(200);
    expect(settledBatch.body.players.map((player) => player.score)).toEqual([2, 3]);

    const printable = await request(app).get('/api/cards/printable-qrs');
    expect(printable.status).toBe(200);
    const health = await request(app).get('/api/v2/game/health');
    expect(health.status).toBe(200);
  });

  test('recovers the canonical route, position, score, and capability after a server restart', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin']));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    const trackCallsBefore =
      gameSessionRouter.gameService.trackService.getRandomTrack.mock.calls.length;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));
    const activeRound = await request(app)
      .post(`/api/v2/game/session/${id}/round`)
      .set(auth(token));
    const liveSession = gameSessionRouter.gameService.sessions.get(id);
    liveSession.players[0].boardPosition = 9;
    liveSession.players[0].score = 14;
    await gameSessionRouter.gameService.persistSession(id);

    gameSessionRouter.gameService.sessions.clear();
    gameSessionRouter.gameService.initialized = false;
    const recovered = await request(app)
      .get(`/api/v2/game/session/${id}`)
      .set(auth(token));

    expect(recovered.status).toBe(200);
    expect(recovered.body.session.players[0]).toMatchObject({
      boardPosition: 9,
      score: 14,
    });
    expect(recovered.body.session.worldTourRoutes.player_1).toHaveLength(22);
    expect(gameSessionRouter.gameService.verifyCapability(id, token)).toBe(true);

    const resumedRound = await request(app)
      .post(`/api/v2/game/session/${id}/round`)
      .set(auth(token));
    expect(resumedRound.body.round.number).toBe(activeRound.body.round.number);
    expect(
      gameSessionRouter.gameService.trackService.getRandomTrack,
    ).toHaveBeenCalledTimes(trackCallsBefore + 1);
  });

  test('generates default World Tour routes when none are sent', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send({ players: ['Ada', 'Lin'], playMode: 'physical' });

    expect(created.status).toBe(201);
    const { worldTourRoutes } = gameSessionRouter.gameService.sessions.get(created.body.session.id);
    expect(Object.keys(worldTourRoutes)).toEqual(['player_1', 'player_2']);
    expect(worldTourRoutes.player_1).toHaveLength(22);
    expect(worldTourRoutes.player_2).toHaveLength(22);
  });

  test('does not acknowledge or keep a mutation when its durable write fails', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin']));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    testPersistence.save.mockRejectedValueOnce(new Error('database unavailable'));

    const started = await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));

    expect(started.status).toBe(503);
    expect(started.body.success).toBe(false);
    expect(gameSessionRouter.gameService.getStatus(id).session.status).toBe('created');
  });

  test('settles modifiers atomically before deciding game over and returns canonical scores', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { targetScore: 3 }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    const session = gameSessionRouter.gameService.sessions.get(id);
    session.players[0].score = 0;
    session.players[0].boardPosition = 19;
    // Canonical alliance must exist server-side (client modifiers are not trusted).
    session.alliances.push({
      id: 'all_test_1',
      player1Id: 'player_1',
      player2Id: 'player_2',
      roundsLeft: 2,
      createdAtRound: 0,
      status: 'active',
    });
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));

    await request(app)
      .post(`/api/v2/game/session/${id}/round`)
      .set(auth(token));
    const belowTarget = await request(app)
      .post(`/api/v2/game/session/${id}/reveal`)
      .set(auth(token))
      .send({
        winnerId: 'player_1',
        scoreModifiers: { alliancePartnerId: 'player_2' },
      });

    expect(belowTarget.status).toBe(200);
    // Alliance ya no reparte 50/50: el ganador conserva sus puntos y el aliado suma +1.
    expect(belowTarget.body.players[0].score).toBe(1);
    expect(belowTarget.body.players[1].score).toBe(1);
    expect(belowTarget.body.players[0].boardPosition).toBe(20);
    expect(belowTarget.body.results.gameOver).not.toBe(true);

    await request(app)
      .post(`/api/v2/game/session/${id}/round`)
      .set(auth(token));
    const invalidSettlement = await request(app)
      .post(`/api/v2/game/session/${id}/reveal`)
      .set(auth(token))
      .send({
        winnerId: 'player_1',
        scoreModifiers: { alliancePartnerId: 'not-a-player' },
      });
    expect(invalidSettlement.status).toBe(400);
    expect(session.players[1].score).toBe(1);
    expect(session.currentRound).not.toBeNull();

    // B-SIDE must be active server-side (client modifier hint is not trusted).
    session.players[0].effects = session.players[0].effects || {};
    session.players[0].effects.bSideActive = true;

    const finalSettlement = await request(app)
      .post(`/api/v2/game/session/${id}/reveal`)
      .set(auth(token))
      .send({
        winnerId: 'player_1',
        scoreModifiers: { bSidePlayerId: 'player_1' },
      });
    expect(finalSettlement.status).toBe(200);
    expect(finalSettlement.body.players[0].score).toBe(3);
    expect(finalSettlement.body.results.gameOver).toBe(true);

    const finishedRound = await request(app)
      .post(`/api/v2/game/session/${id}/round`)
      .set(auth(token));
    expect(finishedRound.status).toBe(200);
    expect(finishedRound.body.gameOver).toBe(true);
    expect(finishedRound.body.round).toBeUndefined();
  });

  test('rejects activation with a card type instead of cardId or without ownership', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin']));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));

    const result = await request(app)
      .post(`/api/v2/game/session/${id}/power`)
      .set(auth(token))
      .send({ playerId: 'player_1', cardId: 'replay' });

    expect(result.status).toBe(400);
    expect(result.body.success).toBe(false);
  });

  test('exposes the World Tour Double Platinum modifier endpoint', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin']));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));

    const result = await request(app).post(
      `/api/v2/game/session/${id}/double-platinum`,
    ).set(auth(token));
    expect(result.status).toBe(200);
    expect(result.body.active).toBe(true);
  });

  test('requires a valid playMode when creating a session', async () => {
    const missing = await request(app)
      .post('/api/v2/game/session')
      .send({
        players: ['Ada', 'Lin'],
        worldTourRoutes: createWorldTourRoutes(['Ada', 'Lin']),
      });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe('playMode inválido');

    const invalid = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { playMode: 'cassette' }));
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('playMode inválido');
  });

  test('in Streaming the GM can only bet for their own player', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { playMode: 'digital', gmPlayerId: 'player_1' }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    const live = gameSessionRouter.gameService.sessions.get(id);
    live.status = 'playing';
    live.round = 1;
    await request(app).post(`/api/v2/game/session/${id}/round`).set(auth(token));
    expect(live.currentRound.status).toBe('betting');

    const bet = (playerId) => request(app)
      .post(`/api/v2/game/session/${id}/bet`)
      .set(auth(token))
      .send({ playerId, tokens: 2 });
    const forOther = await bet('player_2');
    expect(forOther.status).toBe(403);
    expect(forOther.body.code).toBe('BET_NOT_OWNER');
    expect((await bet('player_1')).body.success).toBe(true);
    expect(Object.keys(live.currentRound.bets)).toEqual(['player_1']);
  });

  test('reveals and applies a Streaming backstage card, which cannot be discarded', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { playMode: 'digital' }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    expect(created.body.session.config).toMatchObject({
      playMode: 'digital',
      backstageInterval: 3,
    });
    expect(created.body.session.backstageDeck).toBeUndefined();

    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));
    const live = gameSessionRouter.gameService.sessions.get(id);
    live.players[0].boardPosition = 2;
    await request(app)
      .post(`/api/v2/game/session/${id}/round`)
      .set(auth(token));

    const reveal = await request(app)
      .post(`/api/v2/game/session/${id}/reveal`)
      .set(auth(token))
      .send({ winnerId: 'player_1' });
    expect(reveal.status).toBe(200);
    expect(reveal.body.results.backstage).toMatchObject({
      playerId: 'player_1',
      position: 3,
      cityId: 'city_0_3',
    });
    expect(reveal.body.session.backstageCard).toEqual(
      reveal.body.results.backstage,
    );
    expect(reveal.body.session.backstageDeck).toBeUndefined();
    expect(reveal.body.session.lastBackstageCard).toBeUndefined();

    live.backstageCard = {
      playerId: 'player_1',
      cardType: 'SOLD_OUT',
      position: 3,
      cityId: 'city_0_3',
    };
    const wrongSource = await request(app)
      .post(`/api/v2/game/session/${id}/reaction-cards/apply`)
      .set(auth(token))
      .send({ sourcePlayerId: 'player_2', cardType: 'SOLD_OUT' });
    expect(wrongSource.status).toBe(400);
    expect(live.backstageCard).not.toBeNull();

    const applied = await request(app)
      .post(`/api/v2/game/session/${id}/reaction-cards/apply`)
      .set(auth(token))
      .send({ sourcePlayerId: 'player_1', cardType: 'SOLD_OUT' });
    expect(applied.status).toBe(200);
    expect(live.backstageCard).toBeNull();

    live.backstageCard = {
      playerId: 'player_1',
      cardType: 'SOLD_OUT',
      position: 3,
      cityId: 'city_0_3',
    };
    const discarded = await request(app)
      .post(`/api/v2/game/session/${id}/backstage/discard`)
      .set(auth(token))
      .send({ playerId: 'player_1' });
    expect(discarded.status).toBe(404);
    expect(live.backstageCard).not.toBeNull();
  });

  test('runs an unplayed Streaming card when the next round starts', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { playMode: 'digital' }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));
    const live = gameSessionRouter.gameService.sessions.get(id);
    live.backstageCard = {
      playerId: 'player_1',
      cardType: 'SOLD_OUT',
      position: 3,
      cityId: 'city_0_3',
    };

    const round = await request(app)
      .post(`/api/v2/game/session/${id}/round`)
      .set(auth(token));

    expect(round.status).toBe(200);
    expect(live.backstageCard).toBeNull();
    expect(live.players[0].score).toBe(1);
  });

  test('activates B-SIDE after 4 losses, not 3 (aligned with Expo threshold)', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { targetScore: 99 }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));
    const live = gameSessionRouter.gameService.sessions.get(id);

    const playRound = async (winnerId) => {
      await request(app)
        .post(`/api/v2/game/session/${id}/round`)
        .set(auth(token));
      return request(app)
        .post(`/api/v2/game/session/${id}/reveal`)
        .set(auth(token))
        .send({ winnerId });
    };

    await playRound('player_1');
    await playRound('player_1');
    const third = await playRound('player_1');
    expect(third.body.results.comboStatus.type).toBe('HOT_STREAK');
    expect(third.body.results.bSideActivatedPlayerIds).toEqual([]);
    expect(live.players[1].effects.lossStreak).toBe(3);
    expect(live.players[1].effects.bSideActive).toBe(false);

    // 4th round: player_2 reaches 4 consecutive losses (no new HOT_STREAK).
    const fourth = await playRound('player_1');
    expect(fourth.body.results.bSideActivatedPlayerIds).toEqual(['player_2']);
    expect(live.players[1].effects.bSideActive).toBe(true);
  });

  test('postpones B-SIDE when HOT_STREAK fires in the same round', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin', 'Bob'], { targetScore: 99 }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));
    const live = gameSessionRouter.gameService.sessions.get(id);

    const playRound = async (winnerId) => {
      await request(app)
        .post(`/api/v2/game/session/${id}/round`)
        .set(auth(token));
      return request(app)
        .post(`/api/v2/game/session/${id}/reveal`)
        .set(auth(token))
        .send({ winnerId });
    };

    // player_2 acumula derrotas: 1, 2, 3... mientras player_1 gana las suyas.
    await playRound('player_3');
    await playRound('player_1');
    await playRound('player_1');
    // Ronda del HOT_STREAK: player_1 va por su 3ª victoria consecutiva y
    // player_2 llega a 4 derrotas en la MISMA ronda. B-SIDE debe posponerse.
    const comboRound = await playRound('player_1');
    expect(comboRound.body.results.comboStatus.type).toBe('HOT_STREAK');
    expect(comboRound.body.results.bSideActivatedPlayerIds).toEqual([]);
    expect(live.players[1].effects.lossStreak).toBe(4);
    expect(live.players[1].effects.bSideActive).toBe(false);

    // Next round without combo: B-SIDE activates (streak 5 >= 4).
    const next = await playRound('player_1');
    expect(next.body.results.bSideActivatedPlayerIds).toContain('player_2');
  });

  test('rejects partner-required reaction cards with fewer than 3 players', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { playMode: 'digital' }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));
    const live = gameSessionRouter.gameService.sessions.get(id);
    live.backstageCard = {
      playerId: 'player_1',
      cardType: 'FEATURING',
      position: 3,
      cityId: 'city_0_3',
    };

    const denied = await request(app)
      .post(`/api/v2/game/session/${id}/reaction-cards/apply`)
      .set(auth(token))
      .send({ sourcePlayerId: 'player_1', cardType: 'FEATURING', targetPlayerId: 'player_2' });

    expect(denied.status).toBe(400);
    expect(denied.body.code).toBe('INSUFFICIENT_PLAYERS');
    expect(live.backstageCard).not.toBeNull();
    expect(live.activeEffects.some((e) => e.type === 'FEATURING')).toBe(false);
  });

  test('rejects DUEL and ALLIANCE with fewer than 3 players', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { playMode: 'digital' }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));
    const live = gameSessionRouter.gameService.sessions.get(id);

    for (const cardType of ['DUEL', 'ALLIANCE']) {
      live.backstageCard = {
        playerId: 'player_1',
        cardType,
        position: 3,
        cityId: 'city_0_3',
      };
      const denied = await request(app)
        .post(`/api/v2/game/session/${id}/reaction-cards/apply`)
        .set(auth(token))
        .send({ sourcePlayerId: 'player_1', cardType, targetPlayerId: 'player_2' });

      expect(denied.status).toBe(400);
      expect(denied.body.code).toBe('INSUFFICIENT_PLAYERS');
    }
    expect(live.activeEffects.some((e) => ['DUEL', 'ALLIANCE'].includes(e.type))).toBe(false);
  });

  test('awards a random Power Card on a digital combo without QR scanning', async () => {
    const created = await request(app)
      .post('/api/v2/game/session')
      .send(sessionConfig(['Ada', 'Lin'], { playMode: 'digital', targetScore: 99 }));
    const id = created.body.session.id;
    const token = created.body.capabilityToken;
    await request(app)
      .post(`/api/v2/game/session/${id}/start`)
      .set(auth(token));

    let reveal;
    for (let i = 0; i < 3; i++) {
      await request(app)
        .post(`/api/v2/game/session/${id}/round`)
        .set(auth(token));
      const startRound = await request(app)
        .post(`/api/v2/game/session/${id}/round/start`)
        .set(auth(token));
      expect(startRound.status).toBe(200);
      reveal = await request(app)
        .post(`/api/v2/game/session/${id}/reveal`)
        .set(auth(token))
        .send({ winnerId: 'player_1' });
      expect(reveal.status).toBe(200);
    }

    expect(reveal.body.results.comboStatus).toMatchObject({ type: 'HOT_STREAK' });
    expect(reveal.body.results.comboStatus.cardAwarded).toMatchObject({
      id: expect.any(String),
      type: expect.stringMatching(/^(replay|festival|double_platinum|label_fee)$/),
      name: expect.any(String),
      description: expect.any(String),
      emoji: expect.any(String),
      usageLimit: expect.any(Number),
    });
    expect(reveal.body.results.comboStatus.cardAwarded.qrCode).toMatch(/^HITBACK_PC_/);
  });
});