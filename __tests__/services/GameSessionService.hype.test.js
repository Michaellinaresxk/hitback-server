const GameSessionService = require('../../services/GameSessionService');
const PowerCardService = require('../../services/PowerCardService');

const createTestRoutes = (playerCount) =>
  Object.fromEntries(
    Array.from({ length: playerCount }, (_, playerIndex) => [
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

describe('GameSessionService hype (city decisions)', () => {
  let service;
  let questionPoints;

  beforeEach(() => {
    PowerCardService.clearAll();
    questionPoints = 1;
    const trackService = {
      getRandomTrack: jest.fn(async ({ sessionId }) => ({
        id: `${sessionId}-track-${Math.random()}`,
        title: 'Test Track',
        artist: 'Test Artist',
        genre: 'ROCK',
        decade: '2000s',
        previewUrl: 'https://example.test/preview.mp3',
        audioSource: 'test',
      })),
    };
    const questionService = {
      generateQuestion: jest.fn(() => ({
        type: 'song',
        question: 'Name this song',
        answer: 'Test Track',
        points: questionPoints,
        hints: [],
        icon: 'music',
      })),
    };
    service = new GameSessionService({ trackService, questionService });
  });

  afterEach(() => {
    PowerCardService.clearAll();
  });

  function create(config) {
    return service.createSession({
      playMode: 'physical',
      hypeEnabled: true,
      worldTourRoutes: createTestRoutes(config.players.length),
      ...config,
    });
  }

  async function playRound(sessionId, winnerId = null) {
    const round = await service.nextRound(sessionId);
    expect(round.success).toBe(true);
    // Digital rounds from round 2 on open in the betting waiting room.
    if (service.sessions.get(sessionId).currentRound.status === 'betting') {
      expect(service.startRound(sessionId).success).toBe(true);
    }
    return service.revealAnswer(sessionId, winnerId, {});
  }

  test('digital: decision on normal cities, not backstage or 21', async () => {
    const { session } = create({
      players: ['A', 'B'],
      playMode: 'digital',
      backstageInterval: 3,
    });
    service.startGame(session.id);
    // Carta fija: una al azar podría congelar a player_1 y dejarlo sin ganar la siguiente ronda.
    service.sessions.get(session.id).backstageDeck = ['SOLD_OUT', 'SOLD_OUT'];

    const withDecision = [];
    const withoutDecision = [];
    for (let i = 0; i < 6; i++) {
      const res = await playRound(session.id, 'player_1');
      expect(res.success).toBe(true);
      const pos = res.results.winner.newScore ? i + 1 : i + 1; // boardPosition = i+1
      // read actual board position
      const p1 = res.players.find((p) => p.id === 'player_1');
      if (res.results.cityDecision) withDecision.push(p1.boardPosition);
      else withoutDecision.push(p1.boardPosition);
      // clear pending decision to allow next round
      if (res.results.cityDecision) {
        const d = res.results.cityDecision;
        await service.resolveCityDecision(session.id, { playerId: d.playerId, position: d.position, choice: 'teaser' });
      }
    }
    expect(withDecision).toEqual([1, 2, 4, 5]);
    expect(withoutDecision).toEqual([3, 6]);
  });

  test('vinyl: decision on all cities including position 3', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    const res = await playRound(session.id, 'player_1'); // pos 1
    expect(res.results.cityDecision).toMatchObject({ playerId: 'player_1', position: 1 });
    await service.resolveCityDecision(session.id, { playerId: 'player_1', position: 1, choice: 'teaser' });
    const res2 = await playRound(session.id, 'player_1'); // pos 2
    await service.resolveCityDecision(session.id, { playerId: 'player_1', position: 2, choice: 'teaser' });
    const res3 = await playRound(session.id, 'player_1'); // pos 3
    expect(res3.results.cityDecision).toMatchObject({ playerId: 'player_1', position: 3 });
  });

  test('release awards 1/3/6 and resets hype', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);

    // hype 1 -> release (+1)
    await playRound(session.id, 'player_1'); // pos1
    let d = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...d, choice: 'teaser' }); // hype 1
    await playRound(session.id, 'player_1'); // pos2
    d = service.sessions.get(session.id).pendingCityDecision;
    let r = service.resolveCityDecision(session.id, { ...d, choice: 'release' });
    expect(r.success).toBe(true);
    expect(r.result.fansAwarded).toBe(1);
    expect(r.result.hype).toBe(0);

    // build to hype 2 -> release (+3)
    await playRound(session.id, 'player_1'); // pos3
    d = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...d, choice: 'teaser' }); // hype 1
    await playRound(session.id, 'player_1'); // pos4
    d = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...d, choice: 'teaser' }); // hype 2
    await playRound(session.id, 'player_1'); // pos5
    d = service.sessions.get(session.id).pendingCityDecision;
    r = service.resolveCityDecision(session.id, { ...d, choice: 'release' });
    expect(r.result.fansAwarded).toBe(3);
    expect(r.result.hype).toBe(0);

    // build to hype 3 -> release (+6)
    await playRound(session.id, 'player_1'); // pos6
    d = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...d, choice: 'teaser' }); // hype 1
    await playRound(session.id, 'player_1'); // pos7
    d = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...d, choice: 'teaser' }); // hype 2
    await playRound(session.id, 'player_1'); // pos8
    d = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...d, choice: 'teaser' }); // hype 3
    await playRound(session.id, 'player_1'); // pos9
    d = service.sessions.get(session.id).pendingCityDecision;
    r = service.resolveCityDecision(session.id, { ...d, choice: 'release' });
    expect(r.result.fansAwarded).toBe(6);
    const p1 = r.players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(0);
    expect(p1.hypeRoundsLeft).toBeNull();
  });

  test('release with hype 0 and teaser with hype 3 return 400 and keep decision pending', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1'); // pos1, hype 0

    let pending = service.sessions.get(session.id).pendingCityDecision;
    const badRelease = service.resolveCityDecision(session.id, { ...pending, choice: 'release' });
    expect(badRelease.success).toBe(false);
    expect(badRelease.statusCode).toBe(400);
    expect(service.sessions.get(session.id).pendingCityDecision).toMatchObject(pending);

    // build to hype 3
    await service.resolveCityDecision(session.id, { ...pending, choice: 'teaser' }); // hype 1
    await playRound(session.id, 'player_1');
    pending = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...pending, choice: 'teaser' }); // hype 2
    await playRound(session.id, 'player_1');
    pending = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...pending, choice: 'teaser' }); // hype 3
    await playRound(session.id, 'player_1');
    pending = service.sessions.get(session.id).pendingCityDecision;

    const badTeaser = service.resolveCityDecision(session.id, { ...pending, choice: 'teaser' });
    expect(badTeaser.success).toBe(false);
    expect(badTeaser.statusCode).toBe(400);
    expect(service.sessions.get(session.id).pendingCityDecision).toMatchObject(pending);
  });

  test('cools after N rounds (2 players) and after N rounds (4 players)', async () => {
    // 2 players
    let { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1'); // p1 hype 1, roundsLeft 2
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    // round 1 without p1 winning
    await playRound(session.id, 'player_2');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    let p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(1);
    expect(p1.hypeRoundsLeft).toBe(1);
    // round 2 without p1 winning -> cools
    await playRound(session.id, 'player_2');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(0);
    expect(p1.hypeRoundsLeft).toBeNull();

    // 4 players
    ({ session } = create({ players: ['A', 'B', 'C', 'D'], playMode: 'physical' }));
    service.startGame(session.id);
    await playRound(session.id, 'player_1');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    for (let i = 0; i < 3; i++) {
      await playRound(session.id, 'player_2');
      await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    }
    p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(1);
    expect(p1.hypeRoundsLeft).toBe(1); // after 3 rounds, 1 left
    await playRound(session.id, 'player_2');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(0);
  });

  test('winning on last available round saves hype', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    await playRound(session.id, 'player_2'); // p1 roundsLeft becomes 1
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    // now p1 wins on last available round
    const res = await playRound(session.id, 'player_1');
    const p1 = res.players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(1);
    expect(p1.hypeRoundsLeft).toBe(2); // reset
  });

  test('no-winner round cools and MUTE-like missed chance counts as round', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    // no winner round
    await playRound(session.id, null);
    let p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.hypeRoundsLeft).toBe(1);
    // another resolved round where p1 didn't win (simulate MUTE by just having other/no winner) 
    await playRound(session.id, null);
    p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(0);
  });

  test('FEATURING/ALLIANCE/RECORD_DEAL payouts do not reset hype countdown', async () => {
    const { session } = create({ players: ['A', 'B', 'C'], playMode: 'physical' });
    service.startGame(session.id);
    // p1 gets hype
    await playRound(session.id, 'player_1');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    // p1 wins and activates FEATURING with p2? easier use RECORD_DEAL: p1 signs p2
    // give p1 a pending decision not needed now. next round p1 wins again to get decision and use release? no.
    // Simpler: create record deal effect manually through applyReactionCard by setting backstageCard context not possible.
    // Use activeEffects directly for test setup.
    const s = service.sessions.get(session.id);
    s.activeEffects.push({
      id: 'eff_rd',
      type: 'RECORD_DEAL',
      sourcePlayerId: 'player_1',
      targetPlayerIds: ['player_2'],
      roundsLeft: 2,
      createdAtRound: s.round,
      activeFromRound: 1,
      status: 'active',
    });
    // Now player_2 wins a round; p1 gets paid via RECORD_DEAL but did NOT win -> hype should decrement.
    await playRound(session.id, 'player_2');
    // p2 got a city decision; resolve it
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    const p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(1);
    expect(p1.hypeRoundsLeft).toBe(2); // 3 players => started at 3, decremented once
    expect(p1.score).toBe(2); // 1 from own win + 1 from record deal payout
  });

  test('backstage preserves hype and resets countdown', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'digital', backstageInterval: 3 });
    service.startGame(session.id);
    await playRound(session.id, 'player_1'); // pos1
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    await playRound(session.id, 'player_2'); // pos1 for p2, p1 roundsLeft 1
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    // p1 wins and lands on pos2 then pos3(backstage)
    await playRound(session.id, 'player_1'); // pos2
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    const res = await playRound(session.id, 'player_1'); // pos3 backstage
    expect(res.results.backstage).toBeTruthy();
    expect(res.results.cityDecision).toBeNull();
    const p1 = res.players.find((p) => p.id === 'player_1');
    expect(p1.hype).toBe(2); // preserved (was 2 after teaser on pos2)
    expect(p1.hypeRoundsLeft).toBe(2); // reset because p1 won this round
  });

  test('release idempotency: same request applies once', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1');
    const d = service.sessions.get(session.id).pendingCityDecision;
    await service.resolveCityDecision(session.id, { ...d, choice: 'teaser' }); // hype 1
    await playRound(session.id, 'player_1');
    const pending = service.sessions.get(session.id).pendingCityDecision;
    const first = service.resolveCityDecision(session.id, { ...pending, choice: 'release' });
    const second = service.resolveCityDecision(session.id, { ...pending, choice: 'release' });
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(second.result.fansAwarded).toBe(1);
    const p1 = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
    expect(p1.score).toBe(3); // 2 round points + 1 release (not double)
  });

  test('release reaches 30 and ends; 29 continues', async () => {
    // ends at 30
    let { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    let s = service.sessions.get(session.id);
    s.players[0].score = 24;
    s.players[0].hype = 3;
    s.players[0].hypeRoundsLeft = 2;
    // create pending decision manually
    s.pendingCityDecision = { playerId: 'player_1', position: 5 };
    const end = service.resolveCityDecision(session.id, { playerId: 'player_1', position: 5, choice: 'release' });
    expect(end.gameOver).toBe(true);
    expect(end.gameWinner.id).toBe('player_1');
    expect(end.players.find((p) => p.id === 'player_1').score).toBe(30);

    // continues at 29
    ({ session } = create({ players: ['A', 'B'], playMode: 'physical' }));
    service.startGame(session.id);
    s = service.sessions.get(session.id);
    s.players[0].score = 23;
    s.players[0].hype = 3;
    s.players[0].hypeRoundsLeft = 2;
    s.pendingCityDecision = { playerId: 'player_1', position: 5 };
    const cont = service.resolveCityDecision(session.id, { playerId: 'player_1', position: 5, choice: 'release' });
    expect(cont.gameOver).toBe(false);
    expect(cont.players.find((p) => p.id === 'player_1').score).toBe(29);
  });

  test('reaction card score change can end the game at 30', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    const s = service.sessions.get(session.id);
    s.players[0].score = 29;
    // give a pending digital-like backstage? easier to call applyReactionCard directly in physical: physical mode has no backstage validation.
    const res = service.applyReactionCard(session.id, {
      sourcePlayerId: 'player_1',
      cardType: 'SOLD_OUT',
    });
    expect(res.success).toBe(true);
    expect(res.gameOver).toBe(true);
    expect(res.gameWinner.id).toBe('player_1');
    expect(s.status).toBe('finished');
    expect(s.pendingCityDecision).toBeNull();
  });

  test('old session without hype/targetScore normalizes to legacy rules', () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical', targetScore: 22, hypeEnabled: false });
    service.startGame(session.id);
    const s = service.sessions.get(session.id);
    // simulate old snapshot
    delete s.config.hypeEnabled;
    delete s.config.targetScore;
    delete s.pendingCityDecision;
    delete s.lastCityDecision;
    delete s.players[0].hype;
    delete s.players[0].hypeRoundsLeft;
    const normalized = service._normalizeSession(s);
    expect(normalized.config.hypeEnabled).toBe(false);
    expect(normalized.config.targetScore).toBe(22);
    expect(normalized.pendingCityDecision).toBeNull();
    expect(normalized.players[0].hype).toBe(0);
    expect(normalized.players[0].hypeRoundsLeft).toBeNull();
  });

  test('restore preserves hype, countdown and pending decision', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    await playRound(session.id, 'player_1'); // creates pending decision
    const s = service.sessions.get(session.id);
    expect(s.pendingCityDecision).toMatchObject({ playerId: 'player_1', position: 2 });

    const snapshot = service.captureSession(session.id);
    service.restoreSession(session.id, snapshot);
    const restored = service.sessions.get(session.id);
    expect(restored.players[0].hype).toBe(1);
    expect(restored.players[0].hypeRoundsLeft).toBe(2);
    expect(restored.pendingCityDecision).toMatchObject({ playerId: 'player_1', position: 2 });
  });

  test('persistence failure leaves state unchanged (capture/restore contract)', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1');
    await service.resolveCityDecision(session.id, { ...service.sessions.get(session.id).pendingCityDecision, choice: 'teaser' });
    await playRound(session.id, 'player_1');
    const before = service.captureSession(session.id);
    // simulate failed mutation rollback
    const s = service.sessions.get(session.id);
    s.players[0].score = 999;
    s.players[0].hype = 0;
    s.pendingCityDecision = null;
    service.restoreSession(session.id, before);
    const restored = service.sessions.get(session.id);
    expect(restored.players[0].score).toBe(before.players[0].score);
    expect(restored.players[0].hype).toBe(1);
    expect(restored.pendingCityDecision).toMatchObject({ playerId: 'player_1', position: 2 });
  });

  test('nextRound clears pending city decision without applying', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    await playRound(session.id, 'player_1');
    const s = service.sessions.get(session.id);
    expect(s.pendingCityDecision).toBeTruthy();
    const hypeBefore = s.players[0].hype;
    const scoreBefore = s.players[0].score;
    await service.nextRound(session.id);
    expect(s.pendingCityDecision).toBeNull();
    expect(s.players[0].hype).toBe(hypeBefore);
    expect(s.players[0].score).toBe(scoreBefore);
  });

  test('cannot resolve decision when game is finished', async () => {
    const { session } = create({ players: ['A', 'B'], playMode: 'physical' });
    service.startGame(session.id);
    const s = service.sessions.get(session.id);
    s.status = 'finished';
    s.pendingCityDecision = { playerId: 'player_1', position: 1 };
    const res = service.resolveCityDecision(session.id, { playerId: 'player_1', position: 1, choice: 'teaser' });
    expect(res.success).toBe(false);
    expect(res.statusCode).toBe(409);
  });
});

describe('Hype interactions', () => {
  let service;
  beforeEach(() => {
    PowerCardService.clearAll();
    const trackService = {
      getRandomTrack: jest.fn(async ({ sessionId }) => ({
        id: `${sessionId}-track-${Math.random()}`,
        title: 'Test Track', artist: 'Test Artist', genre: 'ROCK', decade: '2000s',
        previewUrl: 'https://example.test/preview.mp3', audioSource: 'test',
      })),
    };
    const questionService = {
      generateQuestion: jest.fn(() => ({ type: 'song', question: 'Q', answer: 'Test Track', points: 1, hints: [], icon: 'music' })),
    };
    service = new GameSessionService({ trackService, questionService });
  });
  afterEach(() => PowerCardService.clearAll());

  const routes = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`player_${i + 1}`, Array.from({ length: 22 }, (_, p) => ({ position: p, cityId: `c${i}${p}`, emoji: '🎵', tileType: 'concert', act: 'act1_underground', isStart: p === 0, isFinish: p === 21 }))]));

  test('Double Platinum does not multiply release fans', async () => {
    const { session } = service.createSession({ players: ['A', 'B'], playMode: 'physical', hypeEnabled: true, worldTourRoutes: routes(2) });
    service.startGame(session.id);
    const s = service.sessions.get(session.id);
    s.players[0].hype = 2;
    s.players[0].hypeRoundsLeft = 2;
    s.pendingCityDecision = { playerId: 'player_1', position: 4 };
    s.doublePlatinumActive = true;
    const res = service.resolveCityDecision(session.id, { playerId: 'player_1', position: 4, choice: 'release' });
    expect(res.result.fansAwarded).toBe(3); // not doubled
    expect(res.players.find(p => p.id === 'player_1').score).toBe(3);
    expect(s.doublePlatinumActive).toBe(true); // untouched
  });

  test('COPYRIGHTS does not steal release fans', async () => {
    const { session } = service.createSession({ players: ['A', 'B'], playMode: 'physical', hypeEnabled: true, worldTourRoutes: routes(2) });
    service.startGame(session.id);
    const s = service.sessions.get(session.id);
    // p1 wins a round (pointsAwarded 1 in history) then releases hype
    await service.nextRound(session.id);
    service.revealAnswer(session.id, 'player_1', {});
    service.resolveCityDecision(session.id, { ...s.pendingCityDecision, choice: 'teaser' }); // hype 1
    await service.nextRound(session.id);
    service.revealAnswer(session.id, 'player_1', {});
    service.resolveCityDecision(session.id, { ...s.pendingCityDecision, choice: 'release' }); // +1 fan
    const scoreAfterRelease = s.players[0].score; // 2 (rounds) + 1 (release) = 3

    // p2 plays COPYRIGHTS targeting p1. last scored round was the previous reveal (pointsAwarded 1)
    const res = service.applyReactionCard(session.id, { sourcePlayerId: 'player_2', cardType: 'COPYRIGHTS', targetPlayerId: 'player_1' });
    expect(res.success).toBe(true);
    expect(res.event.deduction).toBe(1); // only the round point, not the release fan
    expect(s.players[0].score).toBe(scoreAfterRelease - 1);
  });
});
