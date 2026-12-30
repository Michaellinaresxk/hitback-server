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

const createSession = (service, config) =>
  service.createSession({
    playMode: 'physical',
    ...config,
    worldTourRoutes: createTestRoutes(config.players.length),
  });

describe('GameSessionService contracts used by Expo', () => {
  let service;

  beforeEach(() => {
    PowerCardService.clearAll();
    const trackService = {
      getRandomTrack: jest.fn(async ({ sessionId }) => ({
        id: `${sessionId}-track-${Date.now()}`,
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
        points: 1,
        hints: [],
        icon: 'music',
      })),
    };
    service = new GameSessionService({ trackService, questionService });
  });

  afterEach(() => {
    PowerCardService.clearAll();
  });

  test('uses the frontend victory target and returns matching backend player IDs', () => {
    const { session } = createSession(service, { players: ['Ada', 'Lin'] });

    expect(session.config.targetScore).toBe(30);
    expect(session.players.map(({ id }) => id)).toEqual(['player_1', 'player_2']);
  });

  test('preserves an explicit target score override', () => {
    const { session } = createSession(service, {
      players: ['Ada', 'Lin'],
      targetScore: 15,
    });

    expect(session.config.targetScore).toBe(15);
  });

  test('completes create, start, round, bet, reveal and score delta contracts', async () => {
    const { session } = createSession(service, { players: ['Ada', 'Lin'] });
    expect(service.startGame(session.id).success).toBe(true);
    const round = await service.nextRound(session.id);

    expect(round.success).toBe(true);
    expect(round.round.gameMasterAnswer.correct).toBe('Test Track');
    expect(service.placeBet(session.id, 'player_1', 2)).toMatchObject({
      success: true,
      bet: { tokens: 2 },
    });

    const reveal = service.revealAnswer(session.id, 'player_1');
    expect(reveal.success).toBe(true);
    expect(reveal.results.pointsAwarded).toBe(3);
    expect(reveal.players[0].score).toBe(3);
    expect(reveal.players[0].stats.correctAnswers).toBe(1);
    expect(service.applyScoreDelta(session.id, 'player_1', 1, 'TEST')).toMatchObject({
      success: true,
      player: { newScore: 4 },
    });
  });

  test('keeps exact cumulative score and correct-answer count across rounds', async () => {
    const { session } = createSession(service, { players: ['Ada', 'Lin'] });
    service.startGame(session.id);

    await service.nextRound(session.id);
    service.placeBet(session.id, 'player_1', 2);
    const firstReveal = service.revealAnswer(session.id, 'player_1');

    expect(firstReveal.players[0]).toMatchObject({
      score: 3,
      stats: { correctAnswers: 1 },
    });

    await service.nextRound(session.id);
    const secondReveal = service.revealAnswer(session.id, 'player_1');

    expect(secondReveal.players[0]).toMatchObject({
      score: 4,
      stats: { correctAnswers: 2 },
    });
    expect(secondReveal.players[1]).toMatchObject({
      score: 0,
      stats: { correctAnswers: 0 },
    });

    await service.nextRound(session.id);
    const noWinnerReveal = service.revealAnswer(session.id);

    expect(noWinnerReveal.players[0]).toMatchObject({
      score: 4,
      stats: { correctAnswers: 2 },
    });
  });

  test('validates Power Card ownership and consumes cards in the same session', async () => {
    const { session } = createSession(service, { players: ['Ada', 'Lin'] });
    service.startGame(session.id);

    expect(service.usePowerCard(session.id, 'player_1', 'power_replay_001').success).toBe(false);

    PowerCardService.addCardToInventory('player_1', 'power_replay_001', 1, session.id);
    expect(service.usePowerCard(session.id, 'player_1', 'power_replay_001').success).toBe(true);

    await service.nextRound(session.id);
    const reveal = service.revealAnswer(session.id, 'player_1');
    expect(reveal.results.pointsAwarded).toBe(2);
    expect(PowerCardService.getPlayerInventory('player_1', session.id)).toEqual({});
  });

  test('applies Double Platinum from the World Tour tile on the next reveal', async () => {
    const { session } = createSession(service, { players: ['Ada', 'Lin'] });
    service.startGame(session.id);
    expect(service.activateDoublePlatinum(session.id).success).toBe(true);
    await service.nextRound(session.id);

    const reveal = service.revealAnswer(session.id, 'player_1');
    expect(reveal.results.pointsAwarded).toBe(2);
    expect(reveal.results.powerCardEffect.cardName).toBe('DOUBLE PLATINUM');
    expect(service.getStatus(session.id).session.doublePlatinumActive).toBe(false);
  });

  test('does not leak inventories or combo streaks between sessions', () => {
    const first = createSession(service, { players: ['Ada', 'Lin'] }).session;
    const second = createSession(service, { players: ['Ada', 'Lin'] }).session;

    PowerCardService.addCardToInventory('player_1', 'power_replay_001', 1, first.id);
    PowerCardService.processPlayerAnswer('player_1', true, { gameSessionId: first.id });
    PowerCardService.processPlayerAnswer('player_1', true, { gameSessionId: first.id });
    PowerCardService.processPlayerAnswer('player_1', true, { gameSessionId: second.id });

    expect(PowerCardService.getPlayerInventory('player_1', first.id)).toEqual({
      power_replay_001: 1,
    });
    expect(PowerCardService.getPlayerInventory('player_1', second.id)).toEqual({});
    expect(PowerCardService.getComboStatus('player_1', first.id).currentStreak).toBe(2);
    expect(PowerCardService.getComboStatus('player_1', second.id).currentStreak).toBe(1);
  });

  test('advances one tile per winner and ranks by fans then progress at the finish', async () => {
    const { session } = createSession(service, { players: ['Ada', 'Lin'] });
    const live = service.sessions.get(session.id);
    service.startGame(session.id);
    live.players[0].boardPosition = 20;
    live.players[0].score = 8;
    live.players[1].score = 20;
    await service.nextRound(session.id);

    const reveal = service.revealAnswer(session.id, 'player_1');

    expect(reveal.players[0].boardPosition).toBe(21);
    expect(reveal.results.gameOver).toBe(true);
    expect(reveal.results.gameWinner).toMatchObject({
      id: 'player_2',
      score: 20,
      boardPosition: 0,
    });

    live.players[0].score = 20;
    live.players[1].score = 20;
    live.players[1].boardPosition = 20;
    expect(service._checkWinner(live).id).toBe('player_1');
  });

  test('replaces malformed or incomplete World Tour routes with valid defaults', () => {
    const result = service.createSession({
      players: ['Ada', 'Lin'],
      playMode: 'physical',
      worldTourRoutes: { player_1: [] },
    });
    expect(result.success).toBe(true);
    const { worldTourRoutes } = service.sessions.get(result.session.id);
    expect(service._isValidWorldTourRoutes(worldTourRoutes, ['player_1', 'player_2'])).toBe(true);
  });

  test('restores persisted route, progress and capability verification after restart', async () => {
    const { session, capabilityToken } = createSession(service, {
      players: ['Ada', 'Lin'],
    });
    const live = service.sessions.get(session.id);
    live.players[0].boardPosition = 7;
    live.players[0].score = 12;

    let savedSnapshot;
    const persistence = {
      initialize: jest.fn(async () => {}),
      get: jest.fn(async (id) =>
        savedSnapshot?.id === id ? savedSnapshot : null,
      ),
      findByCapabilityToken: jest.fn(async () => savedSnapshot || null),
      count: jest.fn(async () => (savedSnapshot ? 1 : 0)),
      save: jest.fn(async (savedSession) => {
        savedSnapshot = { ...savedSession };
        delete savedSnapshot.capabilityToken;
      }),
      delete: jest.fn(),
    };
    service.persistence = persistence;
    await service.persistSession(session.id);

    const restartedService = new GameSessionService({ persistence });
    await restartedService.initialize();
    await restartedService.getSession(session.id);

    const restored = restartedService.getStatus(session.id).session;
    expect(restored.players[0]).toMatchObject({
      id: 'player_1',
      boardPosition: 7,
      score: 12,
    });
    expect(restored.worldTourRoutes).toEqual(session.worldTourRoutes);
    expect(restartedService.verifyCapability(session.id, capabilityToken)).toBe(true);
    expect(savedSnapshot.capabilityToken).toBeUndefined();
  });

  describe('Vinilo / Streaming backstage', () => {
    const createDigitalSession = (players = ['Ada', 'Lin']) =>
      createSession(service, { players, playMode: 'digital' });

    const startAtPosition = async (sessionId, position) => {
      service.startGame(sessionId);
      const live = service.sessions.get(sessionId);
      live.players[0].boardPosition = position;
      await service.nextRound(sessionId);
      return live;
    };

    test('requires a valid playMode when creating a session', () => {
      const routes = createTestRoutes(2);

      expect(
        service.createSession({ players: ['Ada', 'Lin'], worldTourRoutes: routes }),
      ).toMatchObject({ success: false, error: 'playMode inválido' });
      expect(
        service.createSession({
          players: ['Ada', 'Lin'],
          playMode: 'cassette',
          worldTourRoutes: routes,
        }),
      ).toMatchObject({ success: false, error: 'playMode inválido' });
    });

    test('creates a secret deck and interval only for Streaming', () => {
      const physical = createSession(service, { players: ['Ada', 'Lin'] });
      const digital = createDigitalSession();

      expect(physical.session.config.playMode).toBe('physical');
      expect(physical.session.config.backstageInterval).toBeUndefined();
      expect(physical.session.backstageDeck).toBeUndefined();

      expect(digital.session.config).toMatchObject({
        playMode: 'digital',
        backstageInterval: 3,
      });
      expect(digital.session.backstageDeck).toBeUndefined();
      // 12 cartas menos FEATURING/DUEL/ALLIANCE (2 jugadores).
      expect(service.sessions.get(digital.session.id).backstageDeck).toHaveLength(9);
    });

    test('never draws a backstage card in Vinilo', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin'] });
      const live = await startAtPosition(session.id, 2);

      const reveal = service.revealAnswer(session.id, 'player_1');

      expect(reveal.results.backstage).toBeNull();
      expect(live.backstageCard).toBeUndefined();
      expect(live.backstageDeck).toBeUndefined();
    });

    test('draws and stores the card when a Streaming reveal lands on backstage', async () => {
      const { session } = createDigitalSession();
      const live = await startAtPosition(session.id, 2);

      const reveal = service.revealAnswer(session.id, 'player_1');

      expect(reveal.results.backstage).toMatchObject({
        playerId: 'player_1',
        position: 3,
        cityId: 'city_0_3',
        cardType: expect.any(String),
      });
      expect(reveal.session.backstageCard).toEqual(reveal.results.backstage);
      expect(reveal.session.backstageDeck).toBeUndefined();
      expect(reveal.session.lastBackstageCard).toBeUndefined();
      // Con 2 jugadores el mazo excluye FEATURING/DUEL/ALLIANCE (9 cartas).
      expect(live.backstageDeck).toHaveLength(8);
      expect(live.backstageDeck).not.toContain('DUEL');
      expect(live.backstageDeck).not.toContain('ALLIANCE');
      expect(live.lastBackstageCard).toBe(reveal.results.backstage.cardType);
    });

    test('returns null when Streaming does not land on backstage or nobody wins', async () => {
      const { session } = createDigitalSession();
      await startAtPosition(session.id, 0);

      expect(service.revealAnswer(session.id, 'player_1').results.backstage).toBeNull();

      const live = service.sessions.get(session.id);
      live.players[0].boardPosition = 2;
      await service.nextRound(session.id);
      service.startRound(session.id);
      expect(service.revealAnswer(session.id).results.backstage).toBeNull();
      expect(live.backstageCard).toBeNull();
    });

    test('rejects a mismatched Streaming card and clears it only after a valid apply', async () => {
      const { session } = createDigitalSession();
      const live = await startAtPosition(session.id, 2);
      service.revealAnswer(session.id, 'player_1');
      live.backstageCard = {
        playerId: 'player_1',
        cardType: 'SOLD_OUT',
        position: 3,
        cityId: 'city_0_3',
      };

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_2',
          cardType: 'SOLD_OUT',
        }),
      ).toMatchObject({ success: false, statusCode: 400 });
      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'DUEL',
        }),
      ).toMatchObject({ success: false, statusCode: 400 });
      expect(live.backstageCard.cardType).toBe('SOLD_OUT');
      expect(live.activeEffects).toHaveLength(0);

      const scoreBefore = live.players[0].score;
      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'SOLD_OUT',
        }),
      ).toMatchObject({ success: true });
      expect(live.backstageCard).toBeNull();
      expect(live.players[0].score).toBe(scoreBefore + 1);
    });

    test('discards or rolls over an unused Streaming card', async () => {
      const { session } = createDigitalSession();
      const live = await startAtPosition(session.id, 2);
      service.revealAnswer(session.id, 'player_1');

      expect(service.discardBackstageCard(session.id, 'player_2')).toMatchObject({
        success: false,
        statusCode: 400,
      });
      expect(live.backstageCard).not.toBeNull();
      expect(service.discardBackstageCard(session.id, 'player_1')).toMatchObject({
        success: true,
        discarded: true,
      });
      expect(live.backstageCard).toBeNull();

      live.backstageCard = {
        playerId: 'player_1',
        cardType: 'SOLD_OUT',
        position: 3,
        cityId: 'city_0_3',
      };
      await service.nextRound(session.id);
      expect(live.backstageCard).toBeNull();
    });

    test('recovers sessions saved before the feature as Vinilo', () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin'] });
      const live = service.sessions.get(session.id);
      delete live.config.playMode;

      service._normalizeSession(live);

      expect(live.config.playMode).toBe('physical');
    });
  });

  describe('STOP-BLAST y BAD REVIEW', () => {
    const createPhysicalSession = (players = ['Ada', 'Lin', 'Nia']) =>
      createSession(service, { players });

    test('STOP-BLAST congela a los demás jugadores y solo el portador puede ganar', async () => {
      const { session } = createPhysicalSession();
      service.startGame(session.id);
      await service.nextRound(session.id);
      const live = service.sessions.get(session.id);

      const applied = service.applyReactionCard(session.id, {
        sourcePlayerId: 'player_1',
        cardType: 'STOP_BLAST',
      });
      expect(applied.success).toBe(true);
      expect(applied.players[0].effects).toMatchObject({
        stopBlastActive: true,
        isFrozen: false,
      });
      expect(applied.players[1].effects).toMatchObject({
        stopBlastActive: false,
        isFrozen: true,
        frozenRoundsLeft: 1,
      });
      expect(live.activeEffects[0]).toMatchObject({
        type: 'STOP_BLAST',
        activeFromRound: 1,
      });

      expect(service.revealAnswer(session.id, 'player_2')).toMatchObject({
        success: false,
        reason: 'STOP_BLAST_ACTIVE',
        statusCode: 400,
      });
      expect(service.revealAnswer(session.id, 'player_1').success).toBe(true);

      await service.nextRound(session.id);
      expect(live.activeEffects[0].status).toBe('expired');
      expect(service.revealAnswer(session.id, 'player_2').success).toBe(true);
    });

    test('un STOP-BLAST de Streaming se mantiene activo durante la ronda siguiente', async () => {
      const { session } = createSession(service, {
        players: ['Ada', 'Lin', 'Nia'],
        playMode: 'digital',
      });
      service.startGame(session.id);
      const live = service.sessions.get(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, 'player_1');
      live.backstageCard = {
        playerId: 'player_1',
        cardType: 'STOP_BLAST',
        position: 3,
        cityId: 'city_0_3',
      };

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'STOP_BLAST',
        }).success,
      ).toBe(true);
      expect(live.activeEffects[0].activeFromRound).toBe(2);

      // nextRound expira efectos de la ronda que termina, no los que empiezan.
      await service.nextRound(session.id);
      service.startRound(session.id);
      expect(live.activeEffects[0].status).toBe('active');
      expect(live.players[1].effects.isFrozen).toBe(true);
      expect(service.revealAnswer(session.id, 'player_2')).toMatchObject({
        success: false,
        reason: 'STOP_BLAST_ACTIVE',
      });
      expect(service.revealAnswer(session.id, 'player_1').success).toBe(true);

      await service.nextRound(session.id);
      service.startRound(session.id);
      expect(live.activeEffects[0].status).toBe('expired');
      expect(service.revealAnswer(session.id, 'player_2').success).toBe(true);
    });

    test('BAD REVIEW resta 1 fan a quien obtiene la carta, con o sin objetivo', async () => {
      const { session } = createPhysicalSession();
      service.startGame(session.id);
      await service.nextRound(session.id);
      const live = service.sessions.get(session.id);
      live.players[0].score = 5;
      live.players[1].score = 7;

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'BAD_REVIEW',
          targetPlayerId: 'player_2',
        }),
      ).toMatchObject({ success: true, event: { holderId: 'player_1', delta: -1 } });
      expect(live.players[0].score).toBe(4);
      expect(live.players[1].score).toBe(7);

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'BAD_REVIEW',
        }).success,
      ).toBe(true);
      expect(live.players[0].score).toBe(3);
      expect(live.players[1].score).toBe(7);
    });
  });

  describe('cartas que afectan al portador de la carta', () => {
    test('MUTE congela a quien obtiene la carta, no al oponente, desde la ronda siguiente', async () => {
      const { session } = createSession(service, {
        players: ['Ada', 'Lin'],
        playMode: 'digital',
      });
      service.startGame(session.id);
      const live = service.sessions.get(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, 'player_2');
      live.backstageCard = {
        playerId: 'player_1',
        cardType: 'MUTE',
        position: 3,
        cityId: 'city_0_3',
      };

      const applied = service.applyReactionCard(session.id, {
        sourcePlayerId: 'player_1',
        cardType: 'MUTE',
        targetPlayerId: 'player_2', // heredado de clientes anteriores: se ignora
      });
      expect(applied.success).toBe(true);
      expect(applied.event).toMatchObject({
        action: 'frozen',
        targetPlayerId: 'player_1',
      });
      expect(live.activeEffects[0]).toMatchObject({
        type: 'FREEZE',
        sourceCard: 'MUTE',
        targetPlayerIds: ['player_1'],
        activeFromRound: 2,
      });
      expect(live.players[0].effects.isFrozen).toBe(false);

      await service.nextRound(session.id);
      service.startRound(session.id);
      expect(live.players[0].effects.isFrozen).toBe(true);
      expect(live.players[1].effects.isFrozen).toBe(false);
      expect(service.revealAnswer(session.id, 'player_1')).toMatchObject({
        success: false,
        reason: 'PLAYER_FROZEN',
      });
    });

    test('MANAGEMENT FEE resta 1 al portador e ignora el objetivo', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);
      await service.nextRound(session.id);
      const live = service.sessions.get(session.id);
      live.players[0].score = 5;
      live.players[1].score = 7;

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'MANAGEMENT_FEE',
          targetPlayerId: 'player_2',
        }),
      ).toMatchObject({
        success: true,
        event: { holderId: 'player_1', delta: -1 },
      });
      expect(live.players[0].score).toBe(4);
      expect(live.players[1].score).toBe(7);
    });

    test('COPYRIGHTS sin puntos recientes no falla ni muta puntaje', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);
      await service.nextRound(session.id);
      const live = service.sessions.get(session.id);
      live.players[1].score = 3;

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'COPYRIGHTS',
          targetPlayerId: 'player_2',
          payload: { lastAwardedPoints: 0 },
        }),
      ).toMatchObject({ success: true, event: { deduction: 0, noEffect: true } });
      expect(live.players[1].score).toBe(3);
    });

    test('COPYRIGHTS roba TODOS los puntos de la última ronda', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);
      await service.nextRound(session.id);
      const live = service.sessions.get(session.id);
      live.players[1].score = 3;

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'COPYRIGHTS',
          targetPlayerId: 'player_2',
          payload: { lastAwardedPoints: 2 },
        }),
      ).toMatchObject({ success: true, event: { deduction: 2 } });
      expect(live.players[1].score).toBe(1);
    });

    test('ROYALTIES no hace nada si el current player es el líder', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);
      await service.nextRound(session.id);
      const live = service.sessions.get(session.id);
      live.players[0].score = 5;
      live.players[1].score = 3;

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'ROYALTIES',
        }),
      ).toMatchObject({
        success: true,
        event: { noEffect: true, reason: 'SOURCE_IS_LEADER' },
      });
      expect(live.players[0].score).toBe(5);
      expect(live.players[1].score).toBe(3);
    });

    test('ROYALTIES roba 1 pt al líder cuando el portador no lo es', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);
      await service.nextRound(session.id);
      const live = service.sessions.get(session.id);
      live.players[0].score = 2;
      live.players[1].score = 5;

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'ROYALTIES',
        }),
      ).toMatchObject({ success: true, event: { leaderId: 'player_2', amount: 1 } });
      expect(live.players[0].score).toBe(3);
      expect(live.players[1].score).toBe(4);
    });

    test('RECORD_DEAL da al dueño el 100% de los puntos del firmado durante 2 rondas (unidireccional)', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);
      await service.nextRound(session.id); // round 1

      const applied = service.applyReactionCard(session.id, {
        sourcePlayerId: 'player_1',
        cardType: 'RECORD_DEAL',
        targetPlayerId: 'player_2',
      });
      expect(applied).toMatchObject({
        success: true,
        event: { cardType: 'RECORD_DEAL', ownerId: 'player_1', signedPlayerId: 'player_2', roundsLeft: 2 },
      });

      const live = service.sessions.get(session.id);
      expect(live.activeEffects[0]).toMatchObject({
        type: 'RECORD_DEAL',
        sourcePlayerId: 'player_1',
        targetPlayerIds: ['player_2'],
        roundsLeft: 2,
        status: 'active',
      });

      // Ronda 1: acierta el firmado -> el dueño recibe los mismos puntos (1 pt base).
      const reveal1 = service.revealAnswer(session.id, 'player_2');
      expect(reveal1.success).toBe(true);
      expect(reveal1.results.pointsAwarded).toBe(1);
      const ownerAfter1 = reveal1.players.find((p) => p.id === 'player_1');
      const signedAfter1 = reveal1.players.find((p) => p.id === 'player_2');
      expect(ownerAfter1.score).toBe(1);
      expect(signedAfter1.score).toBe(1);
      expect(reveal1.results.scoreModifiers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'RECORD_DEAL', playerId: 'player_1', signedPlayerId: 'player_2', points: 1 }),
        ]),
      );
      // No se consume: sigue activo.
      expect(live.activeEffects[0].status).toBe('active');

      // Ronda 2: sigue activo y vuelve a pagar.
      await service.nextRound(session.id); // advance from round 1
      expect(live.activeEffects[0]).toMatchObject({ status: 'active', roundsLeft: 1 });
      const reveal2 = service.revealAnswer(session.id, 'player_2');
      const ownerAfter2 = reveal2.players.find((p) => p.id === 'player_1');
      expect(ownerAfter2.score).toBe(2); // +1 otra vez

      // Ronda 3: ya expiró (duró 2 rondas).
      await service.nextRound(session.id); // advance from round 2
      expect(live.activeEffects[0]).toMatchObject({ status: 'expired', roundsLeft: 0 });
      const reveal3 = service.revealAnswer(session.id, 'player_2');
      const ownerAfter3 = reveal3.players.find((p) => p.id === 'player_1');
      const signedAfter3 = reveal3.players.find((p) => p.id === 'player_2');
      expect(ownerAfter3.score).toBe(2); // sin bonus extra
      expect(signedAfter3.score).toBe(3);
    });

    test('RECORD_DEAL es unidireccional y valida jugadores/duplicados', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);
      await service.nextRound(session.id);

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'RECORD_DEAL',
          targetPlayerId: 'player_1',
        }),
      ).toMatchObject({ success: false, statusCode: 400 });

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'RECORD_DEAL',
          targetPlayerId: 'player_2',
        }).success,
      ).toBe(true);

      expect(
        service.applyReactionCard(session.id, {
          sourcePlayerId: 'player_1',
          cardType: 'RECORD_DEAL',
          targetPlayerId: 'player_3',
        }),
      ).toMatchObject({ success: false, statusCode: 400 });

      // Si acierta el dueño (no el firmado), no hay bonus.
      const reveal = service.revealAnswer(session.id, 'player_1');
      const owner = reveal.players.find((p) => p.id === 'player_1');
      const signed = reveal.players.find((p) => p.id === 'player_2');
      expect(owner.score).toBe(1); // solo sus puntos
      expect(signed.score).toBe(0);
      expect(reveal.results.scoreModifiers).toEqual([]);
    });
  });

  describe('awards endgame', () => {
    test('calcula awards al finalizar y expone contadores mínimos', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin', 'Nia'] });
      service.startGame(session.id);

      // Ronda 1: Ada acierta y apuesta token
      await service.nextRound(session.id);
      service.placeBet(session.id, 'player_1', 2);
      service.revealAnswer(session.id, 'player_1'); // +1 base +2 token = 3

      // Ronda 2: Lin acierta
      await service.nextRound(session.id);
      service.revealAnswer(session.id, 'player_2'); // +1

      // aplicar una carta que genera robo/recibido
      // ROYALTIES: player_3 roba al líder (Ada)
      // Necesitamos inyectar pending/allow apply in physical mode: applyReactionCard works in physical too
      const rc = service.applyReactionCard(session.id, {
        sourcePlayerId: 'player_3',
        cardType: 'ROYALTIES',
      });
      expect(rc.success).toBe(true);

      const finalized = service.finalizeSession(session.id, { reason: 'manual' });
      expect(finalized.success).toBe(true);
      expect(Array.isArray(finalized.awards)).toBe(true);
      expect(finalized.awards).toHaveLength(3);

      const ids = finalized.awards.map((a) => a.playerId).sort();
      expect(ids).toEqual(['player_1', 'player_2', 'player_3']);
      // no repetidos salvo fallback
      const nonFallback = finalized.awards.filter((a) => a.awardId !== 'METRO_MUSICIAN').map((a) => a.awardId);
      expect(new Set(nonFallback).size).toBe(nonFallback.length);

      const s = service.sessions.get(session.id);
      const ada = s.players.find((p) => p.id === 'player_1');
      const lin = s.players.find((p) => p.id === 'player_2');
      const nia = s.players.find((p) => p.id === 'player_3');

      expect(ada.stats.tokensBet).toBe(2);
      expect(ada.stats.betPointsWon).toBe(2);
      expect(ada.stats.maxRoundPoints).toBeGreaterThanOrEqual(3);
      expect(lin.stats.correctAnswers).toBe(1);
      // ROYALTIES: nia robó 1 a Ada
      expect(nia.stats.pointsStolenByMe).toBe(1);
      expect(ada.stats.pointsStolenFromMe).toBe(1);
      expect(ada.stats.pointsLostTotal).toBeGreaterThanOrEqual(1);
      expect(nia.stats.cardsUsed.ROYALTIES).toBe(1);
      // awards persistidos en sesión
      expect(s.awards).toEqual(finalized.awards);
    });

    test('finalize recalcula awards para sesiones finished antiguas sin awards', () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin'] });
      service.startGame(session.id);
      session.status = 'finished';
      session.awards = []; // simula sesión vieja
      const res = service.finalizeSession(session.id, { reason: 'manual' });
      expect(res.success).toBe(true);
      expect(res.session.awards).toHaveLength(2);
      expect(res.session.awards.every((a) => a.awardId && a.playerId)).toBe(true);
    });
  });

  describe('Streaming betting room', () => {
    const createDigitalSession = (players = ['Ada', 'Lin', 'Mia']) =>
      service.createSession({
        playMode: 'digital',
        players,
        worldTourRoutes: createTestRoutes(players.length),
      });

    test('ronda 1 en digital va a playing; ronda 2 entra en betting', async () => {
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);

      const r1 = await service.nextRound(session.id);
      expect(r1.success).toBe(true);
      expect(service.sessions.get(session.id).currentRound.status).toBe('playing');

      service.revealAnswer(session.id, 'player_1');
      const r2 = await service.nextRound(session.id);
      expect(r2.success).toBe(true);
      const round2 = service.sessions.get(session.id).currentRound;
      expect(round2.status).toBe('betting');
      expect(round2.roundNumber).toBe(2);
    });

    test('en vinilo la ronda 2 sigue siendo playing', async () => {
      const { session } = createSession(service, { players: ['Ada', 'Lin'] });
      service.startGame(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, 'player_1');
      await service.nextRound(session.id);
      expect(service.sessions.get(session.id).currentRound.status).toBe('playing');
    });

    test('en betting el estado público no contiene pregunta, opciones ni audio pero sí bets y availableTokens', async () => {
      const SessionGateway = require('../../realtime/infrastructure/SessionGateway');
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, 'player_1');
      await service.nextRound(session.id);

      const real = service.sessions.get(session.id);
      // Internal round keeps data prepared
      expect(real.currentRound.question.text).toBeTruthy();
      expect(real.currentRound.track.audioUrl).toBeTruthy();

      const gateway = new SessionGateway(service);
      const pub = gateway.buildPublicState(real, { roomCode: 'ABC123', getPlayer: () => null });
      expect(pub.currentRound.status).toBe('betting');
      expect(pub.currentRound.question).toBeNull();
      expect(pub.currentRound.track).toBeNull();
      expect(pub.currentRound.bets).toEqual({});
      expect(pub.players[0].availableTokens).toEqual([1, 2, 3]);
    });

    test('responder o revelar en betting se rechaza', async () => {
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, 'player_1');
      await service.nextRound(session.id);

      const answer = service.submitPlayerAnswer(session.id, 'player_1', { optionId: 'A', text: 'Test Track' });
      expect(answer.success).toBe(false);
      expect(answer.error).toMatch(/sala de espera/i);

      const reveal = service.revealAnswer(session.id, 'player_1');
      expect(reveal.success).toBe(false);
      expect(reveal.error).toMatch(/sala de espera/i);
    });

    test('acertar con token 3 en una pregunta de 1 punto da 4 fans', async () => {
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, null); // ronda 1 sin ganador
      await service.nextRound(session.id); // ronda 2 -> betting

      const bet = service.placeBet(session.id, 'player_1', 3);
      expect(bet.success).toBe(true);
      expect(bet.bet.tokens).toBe(3);

      const started = service.startRound(session.id);
      expect(started.success).toBe(true);
      expect(service.sessions.get(session.id).currentRound.status).toBe('playing');

      const reveal = service.revealAnswer(session.id, 'player_1');
      expect(reveal.success).toBe(true);
      expect(reveal.results.pointsAwarded).toBe(4);

      const ada = service.sessions.get(session.id).players.find((p) => p.id === 'player_1');
      expect(ada.score).toBe(4);
      expect(ada.availableTokens).toEqual([1, 2]);
    });

    test('perder con token lo consume; "No apostar" no consume nada', async () => {
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, null);
      await service.nextRound(session.id); // betting

      expect(service.placeBet(session.id, 'player_1', 2).success).toBe(true); // apuesta y pierde
      expect(service.placeBet(session.id, 'player_2', 0).success).toBe(true); // no apostar
      service.startRound(session.id);

      service.revealAnswer(session.id, null); // nadie gana

      const real = service.sessions.get(session.id);
      const ada = real.players.find((p) => p.id === 'player_1');
      const lin = real.players.find((p) => p.id === 'player_2');
      expect(ada.availableTokens).toEqual([1, 3]);
      expect(ada.stats.tokensLost).toBe(2);
      expect(lin.availableTokens).toEqual([1, 2, 3]);
      expect(lin.stats.tokensLost).toBe(0);
    });

    test('no se puede repetir un token, decidir dos veces ni apostar en vinilo como "no apostar"', async () => {
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, null);
      await service.nextRound(session.id); // betting ronda 2

      expect(service.placeBet(session.id, 'player_1', 3).success).toBe(true);
      const again = service.placeBet(session.id, 'player_1', 1);
      expect(again.success).toBe(false);
      expect(again.error).toMatch(/ya apost/i);

      service.startRound(session.id);
      service.revealAnswer(session.id, null);
      await service.nextRound(session.id); // ronda 3 betting
      const reused = service.placeBet(session.id, 'player_1', 3);
      expect(reused.success).toBe(false);
      expect(reused.error).toMatch(/ya fue usado|no disponible/i);

      // Vinilo no acepta "no apostar" (0)
      const { session: vinyl } = createSession(service, { players: ['Ada', 'Lin'] });
      service.startGame(vinyl.id);
      await service.nextRound(vinyl.id);
      const noBetVinyl = service.placeBet(vinyl.id, 'player_1', 0);
      expect(noBetVinyl.success).toBe(false);
    });

    test('saltar una ronda sin resolver lleva a sala de espera en digital (ronda 2+)', async () => {
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);
      await service.nextRound(session.id); // ronda 1 playing
      service.revealAnswer(session.id, null); // skip/unresolved
      await service.nextRound(session.id); // ronda 2 debe ser betting
      expect(service.sessions.get(session.id).currentRound.status).toBe('betting');
    });

    test('recuperar la sesión en betting conserva las apuestas', async () => {
      const { session } = createDigitalSession(['Ada', 'Lin']);
      service.startGame(session.id);
      await service.nextRound(session.id);
      service.revealAnswer(session.id, null);
      await service.nextRound(session.id); // betting
      service.placeBet(session.id, 'player_1', 2);
      service.placeBet(session.id, 'player_2', 0);

      const recovered = service.sessions.get(session.id);
      expect(recovered.currentRound.status).toBe('betting');
      expect(recovered.currentRound.bets.player_1.tokenValue).toBe(2);
      expect(recovered.currentRound.bets.player_2.tokenValue).toBe(0);
      expect(recovered.players.find((p) => p.id === 'player_1').availableTokens).toEqual([1, 3]);
    });
  });
});
