/**
 * 🎮 GAME SESSION SERVICE - UPDATED
 *
 * ✅ INTEGRACIÓN CON POWER CARDS
 * - Detecta combos automáticamente
 * - Aplica efectos de cartas a puntos
 * - Registra uso de power cards
 *
 * CAMBIOS:
 * - revealAnswer(): Integración con PowerCardService y ComboTracker
 * - Nuevos métodos: processCombos(), applyPowerCardBonus()
 */

const defaultTrackService = require('./TrackService');
const QuestionService = require('./QuestionService');
const DeezerService = require('./DeezerService');
const PowerCardService = require('./PowerCardService');
const GameSessionPersistence = require('./GameSessionPersistence');
const {
  createDeck,
  drawCard,
  isBackstagePosition,
} = require('./BackstageDeck');
const { BACKSTAGE_INTERVAL, BACKSTAGE_DECK } = require('../constants/backstage');
const { BSIDE_LOSS_THRESHOLD } = require('../constants/lossStreak');
const {
  HYPE_ENABLED,
  HYPE_MAX,
  HYPE_REWARDS,
} = require('../constants/hype');
const {
  applyTeaser,
  releaseAlbum,
  coolDown,
  hasCityDecision,
} = require('./Hype');
const crypto = require('crypto');
const { assignAwards } = require('./awards/assignAwards');

const PLAY_MODES = new Set(['physical', 'digital']);

// Cartas que necesitan un compañero además del portador. Con menos de 3
// jugadores no se reparten ni se pueden aplicar.
const PARTNER_REQUIRED_CARDS = ['FEATURING', 'DUEL', 'ALLIANCE', 'RECORD_DEAL'];
// Cartas que afectan a quien va primero: si hay empate, se sortea a uno.
const LEADER_CARDS = ['ARTIST_HOLD', 'ROYALTIES', 'CHARITY_SHOW'];
// Cada carta tiene tres titulares; los textos viven en los clientes.
const STORY_INDEXES = [0, 1, 2];
const RECORD_DEAL_POINTS = 1;

const CITY_CHOICES = ['teaser', 'release', 'skip'];

const backstagePoolFor = (playerCount) =>
  playerCount < 3
    ? BACKSTAGE_DECK.filter((card) => !PARTNER_REQUIRED_CARDS.includes(card))
    : BACKSTAGE_DECK;

class GameSessionService {
  constructor({
    trackService = defaultTrackService,
    questionService,
    persistence = new GameSessionPersistence(),
    backstageRng = Math.random,
  } = {}) {
    this.trackService = trackService;
    this.questionService = questionService || new QuestionService();
    this.persistence = persistence;
    this.backstageRng = backstageRng;
    this.sessions = new Map();
    this.initialized = false;
  }

  async initialize() {
    if (this.initialized) return;

    await this.persistence.initialize();
    this.initialized = true;
  }

  _normalizeSession(session) {
    if (!session) return session;
    session.gmPlayerId = session.gmPlayerId || null;
    session.alliances = Array.isArray(session.alliances) ? session.alliances : [];
    session.activeEffects = Array.isArray(session.activeEffects) ? session.activeEffects : [];
    session.processedIdempotencyKeys = session.processedIdempotencyKeys && typeof session.processedIdempotencyKeys === 'object'
      ? session.processedIdempotencyKeys
      : {};
    session.doublePlatinumActive = Boolean(session.doublePlatinumActive);
    session.awards = Array.isArray(session.awards) ? session.awards : [];
    session.config = session.config && typeof session.config === 'object' ? session.config : {};
    session.config.playMode = PLAY_MODES.has(session.config.playMode)
      ? session.config.playMode
      : 'physical';
    // Hype: default false for legacy sessions that predate the field.
    session.config.hypeEnabled = session.config.hypeEnabled === true;
    if (session.config.hypeEnabled) {
      session.config.hypeRewards = Array.isArray(session.config.hypeRewards)
        ? session.config.hypeRewards
        : [...HYPE_REWARDS];
    }
    // Legacy exception: old sessions without saved targetScore keep 22.
    if (!Number.isFinite(Number(session.config.targetScore))) {
      session.config.targetScore = 22;
    } else {
      session.config.targetScore = Number(session.config.targetScore);
    }
    if (session.config.playMode === 'digital') {
      session.config.backstageInterval =
        Number.isInteger(session.config.backstageInterval) &&
        session.config.backstageInterval > 0
          ? session.config.backstageInterval
          : BACKSTAGE_INTERVAL;
      session.backstageDeck = Array.isArray(session.backstageDeck)
        ? session.backstageDeck
        : [];
      session.lastBackstageCard = session.lastBackstageCard || null;
    }
    session.backstageCard =
      session.backstageCard && typeof session.backstageCard === 'object'
        ? session.backstageCard
        : null;
    session.pendingCityDecision =
      session.pendingCityDecision && typeof session.pendingCityDecision === 'object'
        ? {
            playerId: session.pendingCityDecision.playerId || null,
            position: Number.isFinite(session.pendingCityDecision.position)
              ? session.pendingCityDecision.position
              : null,
          }
        : null;
    session.lastCityDecision =
      session.lastCityDecision && typeof session.lastCityDecision === 'object'
        ? session.lastCityDecision
        : null;
    session.timer = session.timer && typeof session.timer === 'object'
      ? {
          durationMs: Number(session.timer.durationMs) || (Number(session.config?.timeLimit) || 1200) * 1000,
          remainingMs: Math.max(0, Number(session.timer.remainingMs) || 0),
          startedAt: session.timer.startedAt || session.startedAt || null,
          pausedAt: session.timer.pausedAt || null,
          isPaused: Boolean(session.timer.isPaused),
        }
      : {
          durationMs: (Number(session.config?.timeLimit) || 1200) * 1000,
          remainingMs: (Number(session.timeRemaining) || Number(session.config?.timeLimit) || 1200) * 1000,
          startedAt: session.startedAt || null,
          pausedAt: null,
          isPaused: false,
        };

    session.players = (session.players || []).map((player) => ({
      ...player,
      boardPosition: Number.isFinite(player.boardPosition) ? player.boardPosition : 0,
      availableTokens: Array.isArray(player.availableTokens) ? player.availableTokens : [1, 2, 3],
      powerCards: Array.isArray(player.powerCards) ? player.powerCards : [],
      hype: Math.max(0, Math.min(HYPE_MAX, Number(player.hype) || 0)),
      hypeRoundsLeft:
        Number.isFinite(Number(player.hypeRoundsLeft)) && Number(player.hype) > 0
          ? Math.max(0, Number(player.hypeRoundsLeft))
          : null,
      stats: {
        correctAnswers: 0,
        wrongAnswers: 0,
        tokensWon: 0,
        tokensLost: 0,
        tokensUsed: [],
        combosCompleted: 0,
        powerCardsUsed: 0,
        totalComboStreak: 0,
        tokensBet: 0,
        betPointsWon: 0,
        betPointsLost: 0,
        maxRoundPoints: 0,
        pointsLostTotal: 0,
        pointsStolenByMe: 0,
        pointsStolenFromMe: 0,
        roundsFrozen: 0,
        duelsWon: 0,
        rankAtHalf: null,
        wasFirstAtSomePoint: false,
        cardsUsed: {},
        cardsReceived: {},
        replayFailed: 0,
        wonViaBSide: 0,
        pointsGainedFromOthers: 0,
        ...(player.stats || {}),
      },
      effects: {
        isFrozen: Boolean(player.effects?.isFrozen),
        frozenRoundsLeft: Math.max(0, Number(player.effects?.frozenRoundsLeft) || 0),
        frozenForRound: Number.isFinite(player.effects?.frozenForRound) ? player.effects.frozenForRound : null,
        lossStreak: Math.max(0, Number(player.effects?.lossStreak) || 0),
        bSideActive: Boolean(player.effects?.bSideActive),
        stopBlastActive: Boolean(player.effects?.stopBlastActive),
        duelActive: Boolean(player.effects?.duelActive),
        duelOpponentId: player.effects?.duelOpponentId || null,
        featuringPartnerId: player.effects?.featuringPartnerId || null,
      },
    }));
    return session;
  }

  async getSession(sessionId) {
    const cachedSession = this.sessions.get(sessionId);
    if (cachedSession) return this._normalizeSession(cachedSession);

    await this.initialize();
    const session = await this.persistence.get(sessionId);
    if (session) {
      this._normalizeSession(session);
      this.sessions.set(sessionId, session);
      if (session.powerCardState) PowerCardService.importSessionState(sessionId, session.powerCardState);
    }
    return session;
  }

  async findSessionByCapabilityToken(token) {
    const cachedSession = Array.from(this.sessions.values()).find((session) =>
      this.verifyCapability(session.id, token),
    );
    if (cachedSession) return this._normalizeSession(cachedSession);

    await this.initialize();
    const session = await this.persistence.findByCapabilityToken(token);
    if (session) {
      this._normalizeSession(session);
      this.sessions.set(session.id, session);
      if (session.powerCardState) PowerCardService.importSessionState(session.id, session.powerCardState);
    }
    return session;
  }

  async persistSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error('No se puede persistir una sesión inexistente');
    session.powerCardState = PowerCardService.exportSessionState(sessionId);
    await this.persistence.save(session);
  }

  async deletePersistedSession(sessionId) {
    await this.persistence.delete(sessionId);
  }

  async getPersistedSessionCount() {
    await this.initialize();
    return this.persistence.count();
  }

  captureSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const snapshot = JSON.parse(JSON.stringify(session));
    // Include in-memory power-card state so rollback is atomic with session snapshot.
    snapshot.powerCardState = PowerCardService.exportSessionState(sessionId);
    return snapshot;
  }

  restoreSession(sessionId, snapshot) {
    if (snapshot) {
      const { powerCardState, ...sessionData } = snapshot;
      this._normalizeSession(sessionData);
      this.sessions.set(sessionId, sessionData);
      if (powerCardState) {
        PowerCardService.importSessionState(sessionId, powerCardState);
      } else {
        PowerCardService.clearSessionData(sessionId);
      }
    } else {
      this.sessions.delete(sessionId);
      PowerCardService.clearSessionData(sessionId);
    }
  }

  _getIdempotencyRecord(session, scope, key) {
    if (!key) return null;
    return session.processedIdempotencyKeys?.[`${scope}:${key}`] || null;
  }

  _commitIdempotency(session, scope, key, payload, result) {
    if (!key) return;
    session.processedIdempotencyKeys = session.processedIdempotencyKeys || {};
    session.processedIdempotencyKeys[`${scope}:${key}`] = {
      payload: JSON.stringify(payload ?? null),
      result,
      committedAt: new Date().toISOString(),
    };
    const entries = Object.entries(session.processedIdempotencyKeys);
    if (entries.length > 200) {
      entries
        .sort((a, b) => String(a[1].committedAt).localeCompare(String(b[1].committedAt)))
        .slice(0, entries.length - 200)
        .forEach(([k]) => delete session.processedIdempotencyKeys[k]);
    }
  }

  _idempotencyGuard(session, scope, key, payload) {
    if (!key) return { hit: false };
    const record = this._getIdempotencyRecord(session, scope, key);
    if (!record) return { hit: false };
    const samePayload = record.payload === JSON.stringify(payload ?? null);
    if (samePayload) return { hit: true, result: record.result };
    return { hit: true, conflict: true };
  }

  _getPlayer(session, playerId) {
    return session.players.find((p) => p.id === playerId) || null;
  }

  _mapPlayers(session) {
    return session.players.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      boardPosition: p.boardPosition,
      hype: p.hype ?? 0,
      hypeRoundsLeft: p.hypeRoundsLeft ?? null,
      tokens: Array.isArray(p.availableTokens) ? p.availableTokens.length : 0,
      availableTokens: [...(p.availableTokens || [])],
      powerCards: p.powerCards || [],
      stats: { ...(p.stats || {}) },
      effects: { ...(p.effects || {}) },
    }));
  }

  _activeAlliances(session) {
    return (session.alliances || []).filter((a) => a.status === 'active' && a.roundsLeft > 0);
  }

  _getPlayerAlliance(session, playerId) {
    return this._activeAlliances(session).find(
      (a) => a.player1Id === playerId || a.player2Id === playerId,
    ) || null;
  }

  _syncDerivedPlayerEffects(session) {
    const activeAlliances = this._activeAlliances(session);
    const activeEffects = (session.activeEffects || []).filter((e) => e.status === 'active');
    const activeDuel = activeEffects.find((e) => e.type === 'DUEL' && e.status === 'active');
    const stopBlast = activeEffects.find((e) => e.type === 'STOP_BLAST' && e.status === 'active');
    session.players.forEach((player) => {
      player.effects = player.effects || {};
      const freeze = activeEffects.find(
        (e) =>
          e.type === 'FREEZE' &&
          (e.targetPlayerIds || []).includes(player.id) &&
          (!e.activeFromRound || e.activeFromRound <= (session.round || 0)),
      );
      const inDuel = Boolean(activeDuel && (activeDuel.targetPlayerIds || []).includes(player.id));
      const frozenByDuel = Boolean(activeDuel && !inDuel);
      const inStopBlast = Boolean(stopBlast && stopBlast.sourcePlayerId === player.id);
      const frozenByStopBlast = Boolean(stopBlast && !inStopBlast);
      const roundBlocker = frozenByStopBlast ? stopBlast : frozenByDuel ? activeDuel : null;
      player.effects.isFrozen = Boolean(freeze) || frozenByDuel || frozenByStopBlast;
      player.effects.frozenRoundsLeft = freeze
        ? Math.max(0, Number(freeze.roundsLeft) || 0)
        : roundBlocker
          ? Math.max(0, Number(roundBlocker.roundsLeft) || 1)
          : 0;
      player.effects.frozenForRound = freeze
        ? freeze.createdAtRound ?? null
        : roundBlocker
          ? roundBlocker.createdAtRound ?? null
          : null;

      player.effects.stopBlastActive = inStopBlast;

      player.effects.duelActive = inDuel;
      player.effects.duelOpponentId = inDuel
        ? (activeDuel.targetPlayerIds || []).find((id) => id !== player.id) || null
        : null;

      const featuring = activeEffects.find(
        (e) => e.type === 'FEATURING' && e.status === 'active' && e.sourcePlayerId === player.id,
      );
      player.effects.featuringPartnerId = featuring ? featuring.targetPlayerIds?.[0] || null : null;

      const recordDeal = activeEffects.find(
        (e) => e.type === 'RECORD_DEAL' && e.status === 'active' && e.sourcePlayerId === player.id,
      );
      player.effects.recordDealSignedId = recordDeal ? recordDeal.targetPlayerIds?.[0] || null : null;
      player.effects.recordDealRoundsLeft = recordDeal
        ? Math.max(0, Number(recordDeal.roundsLeft) || 0)
        : 0;

      player.effects.lossStreak = Math.max(0, Number(player.effects.lossStreak) || 0);
      player.effects.bSideActive = Boolean(player.effects.bSideActive);
      // alliance membership is derived from session.alliances, not stored on player
      player._hasAlliance = activeAlliances.some(
        (a) => a.player1Id === player.id || a.player2Id === player.id,
      );
    });
    session.players.forEach((p) => { delete p._hasAlliance; });
  }

  _getRevealEligibility(session, playerId) {
    this._syncDerivedPlayerEffects(session);
    const player = this._getPlayer(session, playerId);
    if (!player) return { eligible: false, reason: 'PLAYER_NOT_FOUND' };
    // Razones específicas primero: STOP_BLAST/DUEL también marcan isFrozen en
    // el estado derivado, pero el cliente necesita saber qué carta bloquea.
    const stopBlast = (session.activeEffects || []).find((e) => e.type === 'STOP_BLAST' && e.status === 'active');
    if (stopBlast && stopBlast.sourcePlayerId !== playerId) {
      return { eligible: false, reason: 'STOP_BLAST_ACTIVE' };
    }

    const duel = (session.activeEffects || []).find((e) => e.type === 'DUEL' && e.status === 'active');
    if (duel && !(duel.targetPlayerIds || []).includes(playerId)) {
      return { eligible: false, reason: 'DUEL_ACTIVE' };
    }

    if (player.effects.isFrozen) return { eligible: false, reason: 'PLAYER_FROZEN' };

    return { eligible: true };
  }

  _updateBSideStreaks(session, winnerId, answers = {}, suppressActivation = false) {
    const newlyActivated = [];
    session.players.forEach((player) => {
      player.effects = player.effects || { lossStreak: 0, bSideActive: false };
      // Acertar, aunque otro fuera más rápido, no es un fallo (en Vinilo no hay respuestas).
      const wasRight = Boolean(answers[player.id]?.isCorrect);
      if (wasRight || (winnerId && player.id === winnerId)) {
        player.effects.lossStreak = 0;
        return;
      }
      const prev = Math.max(0, Number(player.effects.lossStreak) || 0);
      const next = prev + 1;
      player.effects.lossStreak = next;
      // Con HOT_STREAK en la ronda se pospone la activación: el contador sigue
      // subiendo y B-SIDE se activa en el siguiente turno si sigue sin acertar.
      if (next >= BSIDE_LOSS_THRESHOLD && !player.effects.bSideActive && !suppressActivation) {
        player.effects.bSideActive = true;
        newlyActivated.push(player.id);
      }
    });
    return newlyActivated;
  }

  _advanceRoundState(session) {
    // Called when moving to next round. Decrement freeze/round-based effects, expire alliances, clear round-scoped effects.
    (session.activeEffects || []).forEach((effect) => {
      if (effect.status !== 'active') return;
      // FEATURING persiste hasta consumirse en el reveal; no se toca aquí.
      if (!['FREEZE', 'STOP_BLAST', 'DUEL', 'RECORD_DEAL'].includes(effect.type)) return;
      // Una carta entregada entre rondas (backstage de Streaming) empieza a
      // regir en la ronda siguiente; no se consume en este avance. Así sus
      // efectos están activos cuando se revela esa ronda.
      const startsAt = Number(effect.activeFromRound ?? effect.createdAtRound ?? 0);
      if (startsAt > session.round) return;
      if (effect.type === 'FREEZE' || effect.type === 'RECORD_DEAL') {
        effect.roundsLeft = Math.max(0, (Number(effect.roundsLeft) || 0) - 1);
        if (effect.roundsLeft <= 0) effect.status = 'expired';
      } else {
        effect.status = 'expired';
      }
    });

    (session.alliances || []).forEach((alliance) => {
      if (alliance.status !== 'active') return;
      alliance.roundsLeft = Math.max(0, (Number(alliance.roundsLeft) || 0) - 1);
      if (alliance.roundsLeft <= 0) alliance.status = 'expired';
    });

    this._syncDerivedPlayerEffects(session);
  }

  // ═══════════════════════════════════════════════════════════════
  // 🎮 CREAR SESIÓN
  // ═══════════════════════════════════════════════════════════════

  createSession(config = {}) {
    const {
      players = [],
      genres = ['ANY'],
      decades = ['ANY'],
      difficulty = 'ANY',
      targetScore = 30,
      timeLimit = 1200,
      powerCardsPerPlayer = 3,
      worldTourRoutes = null,
      playMode,
      backstageInterval = BACKSTAGE_INTERVAL,
      hypeEnabled = HYPE_ENABLED,
      gmPlayerId = null,
    } = config;

    if (!Array.isArray(players) || players.length < 2 || players.length > 8) {
      return { success: false, error: 'Se requieren entre 2 y 8 jugadores' };
    }

    if (!PLAY_MODES.has(playMode)) {
      return { success: false, error: 'playMode inválido' };
    }

    const playerIds = players.map((_, index) => `player_${index + 1}`);
    let resolvedWorldTourRoutes = worldTourRoutes;
    if (!this._isValidWorldTourRoutes(resolvedWorldTourRoutes, playerIds)) {
      // MVP fallback: generate minimal valid routes server-side (web lobby / quick create)
      resolvedWorldTourRoutes = this._generateDefaultWorldTourRoutes(playerIds);
    }

    const sessionId = this._generateSessionId();
    const capabilityToken = crypto.randomBytes(32).toString('hex');

    const playerList = players.map((name, index) => ({
      id: `player_${index + 1}`,
      name: name || `Jugador ${index + 1}`,
      score: 0,
      boardPosition: 0,
      hype: 0,
      hypeRoundsLeft: null,
      availableTokens: [1, 2, 3],
      powerCards: [],
      stats: {
        correctAnswers: 0,
        wrongAnswers: 0,
        tokensWon: 0,
        tokensLost: 0,
        tokensUsed: [],
        combosCompleted: 0,
        powerCardsUsed: 0,
        totalComboStreak: 0,
        tokensBet: 0,
        betPointsWon: 0,
        betPointsLost: 0,
        maxRoundPoints: 0,
        pointsLostTotal: 0,
        pointsStolenByMe: 0,
        pointsStolenFromMe: 0,
        roundsFrozen: 0,
        duelsWon: 0,
        rankAtHalf: null,
        wasFirstAtSomePoint: false,
        cardsUsed: {},
        cardsReceived: {},
        replayFailed: 0,
        wonViaBSide: 0,
        pointsGainedFromOthers: 0,
      },
      effects: {
        isFrozen: false,
        frozenRoundsLeft: 0,
        frozenForRound: null,
        lossStreak: 0,
        bSideActive: false,
        stopBlastActive: false,
        duelActive: false,
        duelOpponentId: null,
        featuringPartnerId: null,
      },
    }));

    const resolvedGmPlayerId =
      typeof gmPlayerId === 'string' && playerIds.includes(gmPlayerId)
        ? gmPlayerId
        : null;

    const session = {
      id: sessionId,
      capabilityToken,
      capabilityTokenHash: GameSessionPersistence.hashCapabilityToken(capabilityToken),
      status: 'created',
      createdAt: new Date().toISOString(),
      config: {
        genres,
        decades,
        difficulty,
        targetScore,
        timeLimit,
        powerCardsPerPlayer,
        playMode,
        hypeEnabled: Boolean(hypeEnabled),
        ...(hypeEnabled ? { hypeRewards: [...HYPE_REWARDS] } : {}),
        ...(playMode === 'digital'
          ? {
              backstageInterval:
                Number.isInteger(backstageInterval) && backstageInterval > 0
                  ? backstageInterval
                  : BACKSTAGE_INTERVAL,
            }
          : {}),
      },
      players: playerList,
      gmPlayerId: resolvedGmPlayerId,
      worldTourRoutes: resolvedWorldTourRoutes,
      currentPlayerIndex: 0,
      round: 0,
      usedTrackIds: [],
      currentRound: null,
      timeRemaining: timeLimit,
      startedAt: null,
      history: [],
      alliances: [],
      activeEffects: [],
      doublePlatinumActive: false,
      processedIdempotencyKeys: {},
      awards: [],
      pendingCityDecision: null,
      lastCityDecision: null,
      ...(playMode === 'digital'
        ? {
            backstageDeck: createDeck(
              this.backstageRng,
              backstagePoolFor(playerList.length),
            ),
            lastBackstageCard: null,
            backstageCard: null,
          }
        : {}),
      timer: {
        durationMs: Number(timeLimit) * 1000,
        remainingMs: Number(timeLimit) * 1000,
        startedAt: null,
        pausedAt: null,
        isPaused: false,
      },
    };

    this.sessions.set(sessionId, session);
    PowerCardService.clearSessionData(sessionId);

    console.log(`🎮 Sesión creada: ${sessionId}`);
    console.log(`   Jugadores: ${playerList.length}`);
    console.log(`   Tokens por jugador: [1, 2, 3]`);
    console.log(`   ✅ Power Cards System ACTIVO`);

    return {
      success: true,
      session: this._sanitizeSession(session),
      capabilityToken,
    };
  }

  /** Otra partida con los mismos jugadores y la misma música, desde cero. */
  createRematch(sessionId, worldTourRoutes = null) {
    const previous = this.sessions.get(sessionId);
    if (!previous) return { success: false, error: 'Sesión no encontrada' };
    if (previous.status !== 'finished') return { success: false, error: 'La partida no ha terminado' };
    return this.createSession({
      ...previous.config,
      players: previous.players.map((player) => player.name),
      gmPlayerId: previous.gmPlayerId,
      worldTourRoutes,
    });
  }

  verifyCapability(sessionId, token) {
    const session = this.sessions.get(sessionId);
    if (!session || typeof token !== 'string') return false;
    const expected = Buffer.from(
      session.capabilityTokenHash ||
        GameSessionPersistence.hashCapabilityToken(session.capabilityToken || ''),
      'hex',
    );
    const supplied = Buffer.from(
      GameSessionPersistence.hashCapabilityToken(token),
      'hex',
    );
    return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
  }

  // ═══════════════════════════════════════════════════════════════
  // ✅ REVELAR RESPUESTA CON INTEGRACIÓN DE POWER CARDS
  // ═══════════════════════════════════════════════════════════════

  revealAnswer(sessionId, winnerId = null, scoreModifiers = {}, options = {}) {
    const session = this.sessions.get(sessionId);
    // HOT_STREAK tiene prioridad: si se detecta en esta ronda, B-SIDE no se
    // activa aquí (se pospone al siguiente turno si el jugador sigue perdiendo).
    let comboDetectedThisRound = false;

    if (!session) {
      return { success: false, error: 'Sesión no encontrada' };
    }
    if (!session.currentRound) {
      return { success: false, error: 'La ronda ya fue resuelta. Otro jugador ganó primero.', roundResolved: true };
    }
    if (session.currentRound.status === 'betting') {
      return { success: false, error: 'La ronda está en sala de espera' };
    }

    const idempotencyKey = options.idempotencyKey || null;
    const idem = this._idempotencyGuard(session, 'reveal', idempotencyKey, { winnerId, scoreModifiers });
    if (idem.hit) {
      if (idem.conflict) return { success: false, error: 'Conflicto de idempotencia en reveal', statusCode: 409 };
      return idem.result;
    }

    if (winnerId && !session.players.some((player) => player.id === winnerId)) {
      return { success: false, error: 'Jugador ganador no pertenece a la sesión' };
    }

    if (winnerId) {
      const eligibility = this._getRevealEligibility(session, winnerId);
      if (!eligibility.eligible) {
        return {
          success: false,
          error: 'El jugador no es elegible para ganar esta ronda',
          reason: eligibility.reason,
          statusCode: 400,
        };
      }
    }

    const modifierKeys = ['alliancePartnerId', 'featuringPartnerId', 'bSidePlayerId'];
    const invalidModifier =
      !scoreModifiers ||
      typeof scoreModifiers !== 'object' ||
      Array.isArray(scoreModifiers) ||
      Object.keys(scoreModifiers).some((key) => !modifierKeys.includes(key)) ||
      Object.values(scoreModifiers).some(
        (playerId) =>
          typeof playerId !== 'string' ||
          !session.players.some((player) => player.id === playerId),
      ) ||
      (scoreModifiers.alliancePartnerId &&
        scoreModifiers.alliancePartnerId === winnerId) ||
      (scoreModifiers.featuringPartnerId &&
        scoreModifiers.featuringPartnerId === winnerId) ||
      (scoreModifiers.bSidePlayerId &&
        scoreModifiers.bSidePlayerId !== winnerId) ||
      (!winnerId && Object.keys(scoreModifiers).length > 0);
    if (invalidModifier) {
      return { success: false, error: 'Ajustes de puntuación inválidos' };
    }

    // Canonicalize modifiers from server state; reject mismatches when client sends them.
    const canonicalModifiers = {};
    if (winnerId) {
      const alliance = this._getPlayerAlliance(session, winnerId);
      if (alliance) {
        canonicalModifiers.alliancePartnerId =
          alliance.player1Id === winnerId ? alliance.player2Id : alliance.player1Id;
      }
      // FEATURING es unidireccional: solo cobra el portador, cuando gana el elegido.
      const featuring = (session.activeEffects || []).find(
        (e) => e.type === 'FEATURING' && e.status === 'active' &&
          (e.targetPlayerIds || []).includes(winnerId),
      );
      if (featuring) {
        canonicalModifiers.featuringPartnerId = featuring.sourcePlayerId;
      }
      const winner = this._getPlayer(session, winnerId);
      if (winner?.effects?.bSideActive) {
        canonicalModifiers.bSidePlayerId = winnerId;
      }
    }

    for (const key of modifierKeys) {
      if (
        scoreModifiers[key] &&
        canonicalModifiers[key] &&
        scoreModifiers[key] !== canonicalModifiers[key]
      ) {
        return {
          success: false,
          error: `Modificador ${key} no coincide con el estado canónico`,
          statusCode: 400,
        };
      }
      if (scoreModifiers[key] && !canonicalModifiers[key]) {
        // Ignore non-canonical client modifiers (backend is source of truth).
        console.warn(
          `⚠️ Ignoring non-canonical reveal modifier ${key}=${scoreModifiers[key]} for session ${sessionId}`,
        );
      }
    }
    // Only server-derived canonical modifiers affect scoring.
    scoreModifiers = { ...canonicalModifiers };

    const round = session.currentRound;
    const answer = round._answer;

    const results = {
      correctAnswer: answer.correct,
      trackInfo: {
        title: answer.trackTitle,
        artist: answer.trackArtist,
      },
      winner: null,
      pointsAwarded: 0,
      basePoints: round.question.points,
      tokenBonus: 0,
      powerCardEffect: null, // ✅ NUEVA PROP
      comboStatus: null, // ✅ NUEVA PROP
      backstage: null,
    };

    console.log(`\n═══ REVEAL ANSWER ═══`);
    console.log(`Winner: ${winnerId || 'none'}`);
    console.log(`Base points: ${round.question.points}`);

    // ═══════════════════════════════════════════════════════════════
    // PROCESAR GANADOR
    // ═══════════════════════════════════════════════════════════════

    if (winnerId) {
      const winner = session.players.find((p) => p.id === winnerId);

      if (winner) {
        const basePoints = round.question.points;
        const bet = round.bets[winnerId];
        const tokenBonus = bet ? bet.tokenValue : 0;

        // Paso 1: Calcular puntos base con token
        let totalPoints = basePoints + tokenBonus;

        console.log(`✅ ${winner.name} ACIERTA:`);
        console.log(`   Base: ${basePoints} pts`);
        console.log(`   Token: +${tokenBonus} pts`);

        // ✅ CORREGIDO: Registrar token ganado
        if (tokenBonus > 0) {
          winner.stats.tokensWon += tokenBonus;
          winner.stats.betPointsWon = (winner.stats.betPointsWon || 0) + tokenBonus;
        }

        // ═══════════════════════════════════════════════════════════
        // Paso 2: APLICAR EFECTO DE POWER CARD
        // ═══════════════════════════════════════════════════════════

        const powerCardEffect = PowerCardService.applyActiveCardEffect(
          winnerId,
          totalPoints,
          sessionId,
        );

        if (powerCardEffect.cardUsed) {
          totalPoints = powerCardEffect.finalPoints;
          winner.stats.powerCardsUsed++;

          results.powerCardEffect = {
            cardId: powerCardEffect.cardUsed.id,
            cardName: powerCardEffect.cardUsed.name,
            emoji: powerCardEffect.cardUsed.emoji,
            multiplier: powerCardEffect.multiplier,
            basePointsBeforeCard: totalPoints / powerCardEffect.multiplier,
            finalPointsAfterCard: totalPoints,
          };

          console.log(
            `   💥 Power Card ${powerCardEffect.cardUsed.name}: x${powerCardEffect.multiplier}`
          );
          console.log(`   → ${totalPoints} pts (con poder)`);
        } else {
          console.log(`   Total: ${totalPoints} pts`);
        }

        // ═══════════════════════════════════════════════════════════
        // Paso 2b: DOUBLE PLATINUM (flag de ronda, aplica a cualquiera)
        // ═══════════════════════════════════════════════════════════

        if (session.doublePlatinumActive) {
          const beforeDP = totalPoints;
          totalPoints = totalPoints * 2;
          session.doublePlatinumActive = false;
          console.log(`   💿 DOUBLE PLATINUM: ${beforeDP} → ${totalPoints} pts`);

          // Si no hubo power card personal, reportar DP como el efecto
          if (!results.powerCardEffect) {
            results.powerCardEffect = {
              cardId: 'power_double_platinum_001',
              cardName: 'DOUBLE PLATINUM',
              emoji: '💿',
              multiplier: 2,
              basePointsBeforeCard: beforeDP,
              finalPointsAfterCard: totalPoints,
            };
          }
        }

        // ═══════════════════════════════════════════════════════════
        // Paso 3: REGISTRAR RESPUESTA Y DETECTAR COMBOS
        // ═══════════════════════════════════════════════════════════

        console.log(`\n🔍 DEBUG COMBO - Antes de procesar:`);
        console.log(`   Player: ${winnerId}`);
        console.log(`   Round: ${round.roundNumber}`);
        console.log(`   Correct answers antes: ${winner.stats.correctAnswers}`);

        const comboResult = PowerCardService.processPlayerAnswer(
          winnerId,
          true, // Es correcta
          {
            gameSessionId: sessionId,
            roundNumber: round.roundNumber,
            playMode: session.config?.playMode || 'physical',
          }
        );

        console.log(`🔍 DEBUG COMBO - Resultado:`);
        console.log(`   Current Streak: ${comboResult.currentStreak}`);
        console.log(`   Combo Detected: ${comboResult.comboDetected}`);
        console.log(`   Combo Type: ${comboResult.comboType}`);

        // Actualizar stats de combo
        if (comboResult.comboDetected) {
          comboDetectedThisRound = true;
          winner.stats.combosCompleted++;

          results.comboStatus = {
            type: comboResult.comboType,
            message: comboResult.comboMessage,
            cardAwarded: comboResult.cardAwarded,
          };

          console.log(`   🔥 COMBO ACTIVADO: ${comboResult.comboMessage}`);
          console.log(`   🔥 Correct answers TOTAL: ${winner.stats.correctAnswers + 1}`);
        }

        // Actualizar streak en stats
        winner.stats.totalComboStreak = comboResult.currentStreak;

        // Sumar puntos finales
        winner.score += totalPoints;
        winner.stats.correctAnswers++;

        // Limpiar cartas activas
        PowerCardService.clearActiveCards(winnerId, sessionId);

        results.winner = {
          id: winner.id,
          name: winner.name,
          newScore: winner.score,
        };
        results.pointsAwarded = totalPoints;
        results.tokenBonus = tokenBonus;
        winner.stats.maxRoundPoints = Math.max(winner.stats.maxRoundPoints || 0, totalPoints);

        // ═══════════════════════════════════════════════════════════
        // ⚠️ IMPORTANTE: Resetear streak de los jugadores que NO ganaron
        // ═══════════════════════════════════════════════════════════
        console.log(`\n🔄 Reseteando streak de jugadores que NO ganaron:`);
        session.players.forEach((player) => {
          if (player.id !== winnerId) {
            console.log(
              `   ❌ ${player.name} (${player.id}) no ganó esta ronda - reseteando streak`
            );
            PowerCardService.processPlayerAnswer(
              player.id,
              false, // Incorrecto
              { gameSessionId: sessionId, roundNumber: round.roundNumber }
            );

            // ✅ CORREGIDO: Registrar tokens perdidos
            const playerBet = round.bets[player.id];
            if (playerBet && playerBet.tokenValue > 0) {
              player.stats.tokensLost += playerBet.tokenValue;
              player.stats.betPointsLost = (player.stats.betPointsLost || 0) + playerBet.tokenValue;
            }
          }
        });
      }
    } else {
      // ═══════════════════════════════════════════════════════════
      // NADIE ACERTÓ - Registrar respuestas incorrectas para todos
      // ═══════════════════════════════════════════════════════════

      console.log(`😅 Nadie acertó`);

      session.players.forEach((player) => {
        PowerCardService.processPlayerAnswer(
          player.id,
          false, // Incorrecto
          { gameSessionId: sessionId, roundNumber: round.roundNumber }
        );

        // ✅ CORREGIDO: Registrar tokens perdidos cuando nadie acierta
        const playerBet = round.bets[player.id];
        if (playerBet && playerBet.tokenValue > 0) {
          player.stats.tokensLost += playerBet.tokenValue;
          player.stats.betPointsLost = (player.stats.betPointsLost || 0) + playerBet.tokenValue;
        }
      });
    }

    // Log estado de jugadores
    console.log(`\n📊 Estado:`);
    session.players.forEach((p) => {
      const bet = round.bets[p.id];
      const tokenUsed = bet ? `(usó +${bet.tokenValue})` : '';
      const combos = p.stats.combosCompleted > 0 ? ` | ${p.stats.combosCompleted} combos` : '';
      console.log(
        `   ${p.name}: ${p.score} pts, tokens: [${p.availableTokens.join(', ')}] ${tokenUsed}${combos}`
      );
    });

    // Historial
    session.history.push({
      round: round.roundNumber,
      trackId: round.trackId,
      questionType: round.question.type,
      winner: winnerId,
      pointsAwarded: results.pointsAwarded,
      comboDetected: results.comboStatus ? results.comboStatus.type : null,
      powerCardUsed: results.powerCardEffect ? results.powerCardEffect.cardName : null,
      timestamp: new Date().toISOString(),
    });

    session.currentRound = null;

    // Apply every round modifier after base awards and before checking the
    // target score. Validation above ensures no partial settlement is possible.
    const settledModifiers = [];
    if (winnerId && scoreModifiers.alliancePartnerId) {
      // ReactionCardRules: pacto mutuo, ambos ganan 1 pt si cualquiera acierta.
      // El ganador ya recibió sus puntos por la respuesta; el partner recibe +1.
      const partner = session.players.find(
        (player) => player.id === scoreModifiers.alliancePartnerId,
      );
      if (partner) {
        partner.score += 1;
        partner.stats.pointsGainedFromOthers = (partner.stats.pointsGainedFromOthers || 0) + 1;
        settledModifiers.push({ type: 'ALLIANCE', playerId: partner.id, points: 1 });
      }
    }

    if (winnerId && scoreModifiers.featuringPartnerId) {
      const partner = session.players.find(
        (player) => player.id === scoreModifiers.featuringPartnerId,
      );
      partner.score += results.pointsAwarded;
      partner.stats.pointsGainedFromOthers = (partner.stats.pointsGainedFromOthers || 0) + (results.pointsAwarded || 0);
      settledModifiers.push({
        type: 'FEATURING',
        playerId: partner.id,
        points: results.pointsAwarded,
      });
    }

    if (winnerId && scoreModifiers.bSidePlayerId) {
      const player = session.players.find(
        (item) => item.id === scoreModifiers.bSidePlayerId,
      );
      player.score += 1;
      player.stats.wonViaBSide = (player.stats.wonViaBSide || 0) + 1;
      player.stats.maxRoundPoints = Math.max(
        player.stats.maxRoundPoints || 0,
        (results.pointsAwarded || 0) + 1,
      );
      settledModifiers.push({ type: 'B_SIDE', playerId: player.id, points: 1 });
    }

    // RECORD_DEAL: unidireccional. Si acierta el jugador firmado (target),
    // el dueño (source) gana 1 punto. Solo vale en la ronda siguiente.
    if (winnerId) {
      const recordDeals = (session.activeEffects || []).filter(
        (e) =>
          e.type === 'RECORD_DEAL' &&
          e.status === 'active' &&
          (e.targetPlayerIds || []).includes(winnerId) &&
          (!e.activeFromRound || e.activeFromRound <= (session.round || 0)),
      );
      recordDeals.forEach((deal) => {
        const owner = session.players.find((player) => player.id === deal.sourcePlayerId);
        if (owner && results.pointsAwarded > 0) {
          owner.score += RECORD_DEAL_POINTS;
          settledModifiers.push({
            type: 'RECORD_DEAL',
            playerId: owner.id,
            sourcePlayerId: deal.sourcePlayerId,
            signedPlayerId: winnerId,
            points: RECORD_DEAL_POINTS,
          });
        }
      });
    }

    // Consume featuring effect if used
    if (winnerId && canonicalModifiers.featuringPartnerId) {
      const featuring = (session.activeEffects || []).find(
        (e) => e.type === 'FEATURING' && e.status === 'active' &&
          (e.targetPlayerIds || []).includes(winnerId),
      );
      if (featuring) featuring.status = 'consumed';
    }

    // Clear B-SIDE activation on successful comeback (bonus already applied above)
    if (winnerId && canonicalModifiers.bSidePlayerId) {
      const winnerPlayer = this._getPlayer(session, winnerId);
      if (winnerPlayer?.effects) {
        winnerPlayer.effects.bSideActive = false;
        winnerPlayer.effects.lossStreak = 0;
      }
    }
    // Streaming: con la remontada la cuenta empieza de cero para todos. Si no, B-SIDE
    // vuelve a la tele enseguida, por los fallos que otro jugador ya llevaba.
    const comebackRestartsCount =
      Boolean(canonicalModifiers.bSidePlayerId) && session.config?.playMode === 'digital';

    // Update B-SIDE streaks for all players based on round outcome
    // En Vinilo el aviso del combo ocupa la pantalla y B-SIDE espera una ronda.
    // En Streaming no hay aviso de combo: esperar solo lo haría llegar tarde.
    let newlyActivatedBSide = [];
    if (comebackRestartsCount) {
      session.players.forEach((player) => { player.effects.lossStreak = 0; });
    } else {
      newlyActivatedBSide = this._updateBSideStreaks(
        session,
        winnerId,
        round.answers,
        comboDetectedThisRound && session.config?.playMode !== 'digital',
      );
    }

    if (winnerId && session.worldTourRoutes) {
      const winner = session.players.find((player) => player.id === winnerId);
      winner.boardPosition = Math.min(winner.boardPosition + 1, 21);
    }

    if (results.winner) {
      const settledWinner = session.players.find((player) => player.id === results.winner.id);
      results.winner.newScore = settledWinner.score;
    }

    results.scoreModifiers = settledModifiers;
    results.bSideActivatedPlayerIds = newlyActivatedBSide;
    // Para que la tele lo cuente: quién remontó y quién acaba de entrar.
    session.bSide = {
      round: session.round,
      comebackId: canonicalModifiers.bSidePlayerId || null,
      activatedIds: newlyActivatedBSide,
    };
    this._syncDerivedPlayerEffects(session);
    this._refreshAwardTracking(session);

    // Hype cooldown: counts every resolved round (including no-winner rounds).
    let cooledPlayerIds = [];
    if (session.config?.hypeEnabled) {
      ({ cooledPlayerIds } = coolDown(session.players, winnerId, session.players.length));
    }
    results.hypeCooled = cooledPlayerIds;

    // Verificar ganador del juego
    const scoreToWin = Number.isFinite(Number(session.config?.targetScore))
      ? Number(session.config.targetScore)
      : 22;
    const gameWinner = this._finishGameIfWon(session);
    if (gameWinner) {
      results.gameOver = true;
      results.gameWinner = gameWinner;
      results.isCandidate = false;
      results.awards = session.awards;
      results.cityDecision = null;
      console.log(`🏆 GAME OVER - ${gameWinner.name}`);
    } else {
      results.gameOver = false;
      results.cityDecision = null;
      // Near-win warning (1 point away from target)
      const candidate = session.players.find((p) => p.score === scoreToWin - 1);
      if (candidate) {
        results.isCandidate = true;
        results.candidatePlayerId = candidate.id;
        results.candidatePlayerName = candidate.name;
      }

      // Streaming: landing on a backstage tile draws the session card. The draw
      // belongs to this persisted mutation, so a failed snapshot rolls it back.
      if (winnerId && session.config?.playMode === 'digital') {
        const winner = this._getPlayer(session, winnerId);
        const interval = session.config.backstageInterval || BACKSTAGE_INTERVAL;
        if (winner && isBackstagePosition(winner.boardPosition, interval)) {
          const { card, deck } = drawCard(
            session.backstageDeck,
            session.lastBackstageCard,
            this.backstageRng,
            backstagePoolFor(session.players.length),
          );
          session.backstageDeck = deck;
          session.lastBackstageCard = card;
          const route = session.worldTourRoutes?.[winnerId];
          const cityId = Array.isArray(route)
            ? route[winner.boardPosition]?.cityId || null
            : null;
          session.backstageCard = {
            playerId: winnerId,
            cardType: card,
            position: winner.boardPosition,
            cityId,
          };
          results.backstage = session.backstageCard;
          console.log(
            `🎟️ BACKSTAGE ${winner.name} @ ${winner.boardPosition}: ${card}`,
          );
        }
      }

      // City decision (hype) - always on landing (core tour flow). Backstage can follow after.
      if (winnerId) {
        const winner = this._getPlayer(session, winnerId);
        const canDecide = !!(
          winner &&
          hasCityDecision(session, winner.boardPosition)
        );
        if (canDecide) {
          session.pendingCityDecision = {
            playerId: winnerId,
            position: winner.boardPosition,
          };
          results.cityDecision = session.pendingCityDecision;
        } else {
          session.pendingCityDecision = null;
          results.cityDecision = null;
        }
      }
    }

    console.log(`═══════════════════════\n`);

    const response = {
      success: true,
      session: this._sanitizeSession(session),
      results,
      players: session.players.map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        boardPosition: p.boardPosition,
        hype: p.hype ?? 0,
        hypeRoundsLeft: p.hypeRoundsLeft ?? null,
        tokens: p.availableTokens.length,
        availableTokens: [...p.availableTokens],
        powerCards: p.powerCards || [],
        stats: {
          correctAnswers: p.stats.correctAnswers || 0,
          wrongAnswers: p.stats.wrongAnswers || 0,
          tokensWon: p.stats.tokensWon || 0,
          tokensLost: p.stats.tokensLost || 0,
          tokensUsed: p.stats.tokensUsed || [],
          combosCompleted: p.stats.combosCompleted || 0,
          powerCardsUsed: p.stats.powerCardsUsed || 0,
          totalComboStreak: p.stats.totalComboStreak || 0,
        },
        effects: p.effects || {},
      })),
    };
    this._commitIdempotency(session, 'reveal', idempotencyKey, { winnerId, scoreModifiers: canonicalModifiers }, response);
    return response;
  }

  /**
   * Aplica un delta de puntos a un jugador en la sesión.
   * Usado por Reaction Cards (frontend-only) para mantener el backend sincronizado.
   *
   * @param {string} sessionId
   * @param {string} playerId  - ID del backend (player_1, player_2, etc.)
   * @param {number} delta     - positivo o negativo
   * @param {string} reason    - para logging (MANAGEMENT_FEE, BAD_REVIEW, etc.)
   */
  applyScoreDelta(sessionId, playerId, delta, reason = 'REACTION_CARD') {
    const result = this.applyScoreAdjustments(sessionId, [
      { playerId, delta, reason },
    ]);
    if (!result.success) return result;
    return {
      ...result,
      player: {
        ...result.adjustments[0],
        id: playerId,
      },
    };
  }

  applyScoreAdjustments(sessionId, adjustments) {
    const session = this.sessions.get(sessionId);
    if (!session) return { success: false, error: 'Sesión no encontrada' };

    if (
      !Array.isArray(adjustments) ||
      adjustments.length === 0 ||
      adjustments.length > 16 ||
      adjustments.some(
        (adjustment) =>
          !adjustment ||
          !session.players.some((player) => player.id === adjustment.playerId) ||
          typeof adjustment.delta !== 'number' ||
          !Number.isFinite(adjustment.delta) ||
          typeof adjustment.reason !== 'string' ||
          adjustment.reason.length === 0 ||
          adjustment.reason.length > 64,
      )
    ) {
      return { success: false, error: 'Ajustes de puntuación inválidos' };
    }

    const settledAdjustments = adjustments.map((adjustment) => {
      const player = session.players.find((item) => item.id === adjustment.playerId);
      const previousScore = player.score;
      player.score = Math.max(0, player.score + adjustment.delta);
      const appliedDelta = player.score - previousScore;
      if (appliedDelta < 0) {
        player.stats.pointsLostTotal = (player.stats.pointsLostTotal || 0) + Math.abs(appliedDelta);
      }
      // Si el ajuste viene de un robo/copyright, el reason suele contenerlo.
      // El tracking fino de stolen se hace en applyReactionCard; aquí solo cubrimos
      // el caso de ajustes manuales/frontend para no perder pointsLostTotal.
      console.log(
        `🎴 ${adjustment.reason}: ${player.name} ${adjustment.delta > 0 ? '+' : ''}${adjustment.delta} (${previousScore} → ${player.score})`,
      );
      return {
        playerId: player.id,
        previousScore,
        newScore: player.score,
        delta: adjustment.delta,
        reason: adjustment.reason,
      };
    });

    this._refreshAwardTracking(session);
    const gameWinner = this._finishGameIfWon(session);

    return {
      success: true,
      adjustments: settledAdjustments,
      gameOver: Boolean(gameWinner),
      gameWinner: gameWinner || null,
      players: session.players.map((player) => ({
        id: player.id,
        name: player.name,
        score: player.score,
        boardPosition: player.boardPosition,
        hype: player.hype ?? 0,
        hypeRoundsLeft: player.hypeRoundsLeft ?? null,
        availableTokens: [...player.availableTokens],
        stats: { ...player.stats },
      })),
    };
  }

  _stablePick(ids, seedStr) {
    if (!ids || ids.length === 0) return null;
    let hash = 0;
    for (let i = 0; i < seedStr.length; i++) hash = ((hash << 5) - hash) + seedStr.charCodeAt(i) | 0;
    const idx = Math.abs(hash) % ids.length;
    return ids[idx];
  }

  /** La última ronda que ganó otro jugador (o `winnerId`, si se pide uno). */
  _findLastScoredRound(session, holderId, winnerId = null) {
    return [...(session.history || [])].reverse().find((entry) =>
      entry?.winner && Number(entry.pointsAwarded) > 0 &&
      (winnerId ? entry.winner === winnerId : entry.winner !== holderId));
  }

  /**
   * A quién afecta una Reaction Card y qué titular le toca. Es estable durante
   * la ronda: la portada de la tele y el efecto real hablan de la misma persona.
   */
  describeReactionCard(session, cardType, holderId) {
    const seed = `${session.id}:${session.round || 0}`;
    const story = this._stablePick(STORY_INDEXES, `${seed}:STORY:${cardType}:${holderId}`);
    if (cardType === 'COPYRIGHTS') {
      return { story, targetPlayerId: this._findLastScoredRound(session, holderId)?.winner || null };
    }
    if (!LEADER_CARDS.includes(cardType)) return { story };

    const maxScore = Math.max(...session.players.map((p) => p.score));
    const leaders = session.players.filter((p) => p.score === maxScore).map((p) => p.id);
    if (cardType !== 'CHARITY_SHOW') {
      // El líder no se roba a sí mismo: en ese caso ROYALTIES no tiene víctima.
      if (cardType === 'ROYALTIES' && leaders.includes(holderId)) return { story, leaderId: null };
      return { story, leaderId: this._stablePick(leaders, `${seed}:${cardType}:${holderId}`), tiedLeaders: leaders.length };
    }
    const leaderId = this._stablePick(leaders, `${seed}:CHARITY_LEADER:${holderId}`);
    const minScore = Math.min(...session.players.map((p) => p.score));
    const last = session.players.filter((p) => p.score === minScore && p.id !== leaderId).map((p) => p.id);
    return {
      story,
      leaderId,
      tiedLeaders: leaders.length,
      recipientId: this._stablePick(last, `${seed}:CHARITY_RECIPIENT:${holderId}`),
      tiedRecipients: last.length,
    };
  }

  _refreshAwardTracking(session) {
    if (!session?.players?.length) return;
    const maxScore = Math.max(...session.players.map((p) => p.score));
    session.players.forEach((p) => {
      if (p.score === maxScore) {
        p.stats.wasFirstAtSomePoint = true;
      }
    });

    if (session._rankAtHalfCaptured) return;
    const limit = Number(session.config?.timeLimit) || 0;
    if (!limit || !session.startedAt) return;
    const elapsedSeconds = Math.max(
      0,
      Math.floor((Date.now() - Date.parse(session.startedAt)) / 1000),
    );
    if (elapsedSeconds >= limit / 2) {
      const ranked = [...session.players].sort(
        (a, b) => b.score - a.score || b.boardPosition - a.boardPosition,
      );
      ranked.forEach((p, idx) => {
        const target = session.players.find((sp) => sp.id === p.id);
        if (target && (target.stats.rankAtHalf === null || target.stats.rankAtHalf === undefined)) {
          target.stats.rankAtHalf = idx + 1;
        }
      });
      session._rankAtHalfCaptured = true;
    }
  }

  _pushEvent(session, event) {
    session.history = session.history || [];
    session.history.push({ ...event, timestamp: new Date().toISOString() });
  }

  applyReactionCard(sessionId, command = {}, options = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return { success: false, error: 'Sesión no encontrada', statusCode: 404 };
    if (session.status !== 'playing') return { success: false, error: 'La sesión no está en juego', statusCode: 400 };

    const { sourcePlayerId, cardType, targetPlayerId = null, payload = {} } = command || {};
    const idempotencyKey = options.idempotencyKey || command.idempotencyKey || null;
    const idemPayload = { sourcePlayerId, cardType, targetPlayerId, payload };
    const idem = this._idempotencyGuard(session, 'reaction', idempotencyKey, idemPayload);
    if (idem.hit) {
      if (idem.conflict) return { success: false, error: 'Conflicto de idempotencia en reaction card', statusCode: 409 };
      return idem.result;
    }

    const source = this._getPlayer(session, sourcePlayerId);
    if (!source) return { success: false, error: 'Jugador origen no encontrado', statusCode: 400 };
    if (targetPlayerId && !this._getPlayer(session, targetPlayerId)) {
      return { success: false, error: 'Jugador objetivo no encontrado', statusCode: 400 };
    }

    // Algunas cartas necesitan otro jugador además del portador. Con menos de
    // 3 jugadores no hay compañero válido: rechazar antes de mutar el estado.
    if (PARTNER_REQUIRED_CARDS.includes(cardType) && session.players.length < 3) {
      return {
        success: false,
        error: 'Esta carta requiere al menos 3 jugadores',
        statusCode: 400,
        code: 'INSUFFICIENT_PLAYERS',
      };
    }

    const isDigital = session.config?.playMode === 'digital';
    let consumesPendingBackstage = false;
    if (isDigital) {
      const pending = session.backstageCard;
      if (!pending) {
        return {
          success: false,
          error: 'No hay carta de backstage pendiente',
          statusCode: 400,
        };
      }
      // Only the exact pending backstage card can be used now.
      if (pending.playerId !== sourcePlayerId || pending.cardType !== cardType) {
        return {
          success: false,
          error: 'No hay carta de backstage para ese jugador',
          statusCode: 400,
        };
      }
      consumesPendingBackstage = true;
    }

    const round = session.round || 0;
    // Activa en la ronda en curso; si la carta llega entre rondas (backstage
    // de Streaming, después del reveal), rige en la ronda que viene.
    const activeFromRound = session.currentRound ? round : round + 1;
    const effectId = `eff_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const subjects = this.describeReactionCard(session, cardType, sourcePlayerId);
    let event = { type: 'REACTION_CARD', cardType, sourcePlayerId, targetPlayerId, round, story: subjects.story };
    let resultData = {};

    const ensureNoDuplicateActive = (type, predicate) => {
      return (session.activeEffects || []).some((e) => e.status === 'active' && e.type === type && (!predicate || predicate(e)));
    };

    // En Streaming la carta es obligatoria: si su efecto ya estaba en marcha se
    // gasta sin efecto, en lugar de dejar al jugador atascado con ella.
    const alreadyActive = (error) => {
      if (!isDigital) return { success: false, error, statusCode: 400 };
      resultData = { noEffect: true, reason: 'ALREADY_ACTIVE' };
      return null;
    };

    // Stats de awards (mínimo) - se cuenta como "usada" solo si la aplicación llega al flujo de éxito.
    const markUsed = () => {
      source.stats.cardsUsed = source.stats.cardsUsed || {};
      source.stats.cardsUsed[cardType] = (source.stats.cardsUsed[cardType] || 0) + 1;
    };
    const markReceived = (playerId, type = cardType) => {
      const p = this._getPlayer(session, playerId);
      if (!p) return;
      p.stats.cardsReceived = p.stats.cardsReceived || {};
      p.stats.cardsReceived[type] = (p.stats.cardsReceived[type] || 0) + 1;
    };

    // STOP BLAST y DUEL dejan fuera a los demás, no a quien saca la carta.
    const markFrozenExcept = (freeIds) => {
      session.players.filter((p) => !freeIds.includes(p.id)).forEach((p) => {
        p.stats.roundsFrozen = (p.stats.roundsFrozen || 0) + 1;
      });
    };

    switch (cardType) {
      case 'MUTE': {
        // La carta se obtiene en el backstage: el silenciado es el portador
        // (current player), no un oponente elegido. Rige en la ronda siguiente.
        const holderId = sourcePlayerId;
        const existing = (session.activeEffects || []).find((e) => e.status === 'active' && e.type === 'FREEZE' && e.sourceCard === 'MUTE' && (e.targetPlayerIds || []).includes(holderId));
        if (existing) {
          existing.status = 'expired';
          resultData = { action: 'unfrozen', targetPlayerId: holderId };
        } else {
          session.activeEffects.push({
            id: effectId, type: 'FREEZE', sourceCard: 'MUTE', sourcePlayerId,
            targetPlayerIds: [holderId], roundsLeft: 1, createdAtRound: round,
            activeFromRound, status: 'active',
          });
          markReceived(holderId, 'MUTE');
          source.stats.roundsFrozen = (source.stats.roundsFrozen || 0) + 1;
          resultData = { action: 'frozen', targetPlayerId: holderId, roundsLeft: 1 };
        }
        break;
      }
      case 'ARTIST_HOLD': {
        const { leaderId, tiedLeaders } = subjects;
        session.activeEffects.push({
          id: effectId, type: 'FREEZE', sourceCard: 'ARTIST_HOLD', sourcePlayerId,
          targetPlayerIds: [leaderId], roundsLeft: 2, createdAtRound: round,
          activeFromRound, status: 'active',
        });
        markReceived(leaderId, 'ARTIST_HOLD');
        const { stats } = this._getPlayer(session, leaderId);
        stats.roundsFrozen = (stats.roundsFrozen || 0) + 2;
        resultData = { leaderId, tiedLeaders, targetPlayerIds: [leaderId], roundsLeft: 2 };
        break;
      }
      case 'STOP_BLAST': {
        if (ensureNoDuplicateActive('STOP_BLAST')) {
          const rejected = alreadyActive('STOP_BLAST ya está activo');
          if (rejected) return rejected;
          break;
        }
        session.activeEffects.push({
          id: effectId, type: 'STOP_BLAST', sourceCard: 'STOP_BLAST', sourcePlayerId,
          targetPlayerIds: [sourcePlayerId], roundsLeft: 1, createdAtRound: round,
          activeFromRound, status: 'active',
        });
        markReceived(sourcePlayerId, 'STOP_BLAST');
        markFrozenExcept([sourcePlayerId]);
        resultData = { holderId: sourcePlayerId };
        break;
      }
      case 'DUEL': {
        if (!targetPlayerId) return { success: false, error: 'targetPlayerId requerido', statusCode: 400 };
        if (targetPlayerId === sourcePlayerId) return { success: false, error: 'No puedes retarte a ti mismo', statusCode: 400 };
        if (ensureNoDuplicateActive('DUEL')) {
          const rejected = alreadyActive('DUEL ya está activo');
          if (rejected) return rejected;
          break;
        }
        session.activeEffects.push({
          id: effectId, type: 'DUEL', sourceCard: 'DUEL', sourcePlayerId,
          targetPlayerIds: [sourcePlayerId, targetPlayerId], roundsLeft: 1,
          createdAtRound: round, activeFromRound, status: 'active',
        });
        markFrozenExcept([sourcePlayerId, targetPlayerId]);
        resultData = { challengerId: sourcePlayerId, opponentId: targetPlayerId };
        break;
      }
      case 'FEATURING': {
        if (!targetPlayerId) return { success: false, error: 'targetPlayerId requerido', statusCode: 400 };
        if (targetPlayerId === sourcePlayerId) return { success: false, error: 'No puedes hacer featuring contigo mismo', statusCode: 400 };
        const existing = (session.activeEffects || []).find((e) => e.status === 'active' && e.type === 'FEATURING' && e.sourcePlayerId === sourcePlayerId);
        if (existing) {
          const rejected = alreadyActive('Ya tienes un FEATURING activo');
          if (rejected) return rejected;
          break;
        }
        session.activeEffects.push({
          id: effectId, type: 'FEATURING', sourceCard: 'FEATURING', sourcePlayerId,
          targetPlayerIds: [targetPlayerId], roundsLeft: 99, createdAtRound: round, status: 'active',
        });
        resultData = { featuringPlayerId: sourcePlayerId, partnerId: targetPlayerId };
        break;
      }
      case 'RECORD_DEAL': {
        if (!targetPlayerId) return { success: false, error: 'targetPlayerId requerido', statusCode: 400 };
        if (targetPlayerId === sourcePlayerId) return { success: false, error: 'No puedes firmarte a ti mismo', statusCode: 400 };
        const existing = (session.activeEffects || []).find((e) => e.status === 'active' && e.type === 'RECORD_DEAL' && e.sourcePlayerId === sourcePlayerId);
        if (existing) {
          const rejected = alreadyActive('Ya tienes un RECORD_DEAL activo');
          if (rejected) return rejected;
          break;
        }
        session.activeEffects.push({
          id: effectId, type: 'RECORD_DEAL', sourceCard: 'RECORD_DEAL', sourcePlayerId,
          targetPlayerIds: [targetPlayerId], roundsLeft: 1, createdAtRound: round,
          activeFromRound, status: 'active',
        });
        resultData = { ownerId: sourcePlayerId, signedPlayerId: targetPlayerId, roundsLeft: 1 };
        break;
      }
      case 'ALLIANCE': {
        const p2 = targetPlayerId;
        if (!p2) return { success: false, error: 'targetPlayerId requerido', statusCode: 400 };
        if (p2 === sourcePlayerId) return { success: false, error: 'No puedes aliarte contigo mismo', statusCode: 400 };
        const p1Has = this._getPlayerAlliance(session, sourcePlayerId);
        const p2Has = this._getPlayerAlliance(session, p2);
        if (p1Has || this._allianceCandidates(session, sourcePlayerId).length === 0) {
          const rejected = alreadyActive('Uno de los jugadores ya tiene alianza activa');
          if (rejected) return rejected;
          break;
        }
        if (p2Has) return { success: false, error: 'Uno de los jugadores ya tiene alianza activa', statusCode: 400 };
        // La alianza rige en la próxima ronda: el contador se reduce al avanzar.
        session.alliances.push({
          id: `all_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          player1Id: sourcePlayerId, player2Id: p2, roundsLeft: 2, createdAtRound: round, status: 'active',
        });
        resultData = { player1Id: sourcePlayerId, player2Id: p2, roundsLeft: 2 };
        break;
      }
      case 'ROYALTIES': {
        const { leaderId, tiedLeaders } = subjects;
        // Si el current player es el líder (o empata en el primer puesto),
        // la carta no tiene efecto: no se roba puntos a sí mismo.
        if (!leaderId) {
          resultData = { noEffect: true, reason: 'SOURCE_IS_LEADER', holderId: sourcePlayerId };
          break;
        }
        const leader = this._getPlayer(session, leaderId);
        const stolen = Math.min(1, leader.score);
        leader.score = Math.max(0, leader.score - 1);
        source.score += 1;
        if (stolen > 0) {
          leader.stats.pointsLostTotal = (leader.stats.pointsLostTotal || 0) + stolen;
          leader.stats.pointsStolenFromMe = (leader.stats.pointsStolenFromMe || 0) + stolen;
          source.stats.pointsStolenByMe = (source.stats.pointsStolenByMe || 0) + stolen;
        }
        resultData = { leaderId, holderId: sourcePlayerId, amount: 1, tiedLeaders };
        break;
      }
      case 'COPYRIGHTS': {
        // Automático: roba los puntos de la última ronda que ganó OTRO jugador.
        // En Streaming el portador siempre acaba de ganar (así llega al
        // backstage), por lo que mirar solo la última ronda la anularía siempre.
        // En Vinilo se respeta targetPlayerId/payload del cliente (compatibilidad).
        const requestedTargetId = isDigital ? null : targetPlayerId;
        const lastScoredRound = this._findLastScoredRound(session, sourcePlayerId, requestedTargetId);

        const resolvedTargetId = requestedTargetId || lastScoredRound?.winner || null;
        const points = Math.max(
          0,
          Number(lastScoredRound?.pointsAwarded ?? (isDigital ? 0 : payload.lastAwardedPoints)) || 0,
        );
        const deduction = points;

        if (!resolvedTargetId || deduction === 0 || resolvedTargetId === sourcePlayerId) {
          resultData = {
            targetPlayerId: resolvedTargetId,
            deduction: 0,
            sourcePoints: points,
            noEffect: true,
            ...(resolvedTargetId === sourcePlayerId ? { reason: 'SELF_TARGET' } : {}),
          };
          break;
        }

        const target = this._getPlayer(session, resolvedTargetId);
        if (!target) {
          return { success: false, error: 'Jugador objetivo no encontrado', statusCode: 400 };
        }
        const stolen = Math.min(deduction, target.score);
        target.score -= stolen;
        source.score += stolen;
        if (stolen > 0) {
          target.stats.pointsLostTotal = (target.stats.pointsLostTotal || 0) + stolen;
          target.stats.pointsStolenFromMe = (target.stats.pointsStolenFromMe || 0) + stolen;
          source.stats.pointsStolenByMe = (source.stats.pointsStolenByMe || 0) + stolen;
        }
        resultData = {
          targetPlayerId: resolvedTargetId,
          targetName: target.name,
          deduction: stolen,
          sourcePoints: points,
          ...(stolen === 0 ? { noEffect: true } : {}),
        };
        break;
      }
      case 'SOLD_OUT': {
        source.score += 1;
        markReceived(sourcePlayerId, 'SOLD_OUT');
        resultData = { holderId: sourcePlayerId, delta: 1 };
        break;
      }
      case 'BAD_REVIEW': {
        // El crítico va contra quien obtiene la carta: no se elige objetivo.
        // Se ignora un targetPlayerId heredado de clientes anteriores.
        source.score = Math.max(0, source.score - 1);
        source.stats.pointsLostTotal = (source.stats.pointsLostTotal || 0) + 1;
        markReceived(sourcePlayerId, 'BAD_REVIEW');
        resultData = { holderId: sourcePlayerId, delta: -1 };
        break;
      }
      case 'MANAGEMENT_FEE': {
        // Es un cargo al artista que obtiene la carta, no a otra banda.
        // No se elige objetivo: se ignora un targetPlayerId heredado.
        source.score = Math.max(0, source.score - 1);
        source.stats.pointsLostTotal = (source.stats.pointsLostTotal || 0) + 1;
        markReceived(sourcePlayerId, 'MANAGEMENT_FEE');
        resultData = { holderId: sourcePlayerId, delta: -1 };
        break;
      }
      case 'CHARITY_SHOW': {
        const { leaderId, recipientId, tiedLeaders, tiedRecipients } = subjects;
        const leader = this._getPlayer(session, leaderId);
        // Sin efecto silencioso: el modal/cliente lo explica, no es un error.
        if (!leader || leader.score <= 0) {
          resultData = { noEffect: true, reason: 'LEADER_NO_POINTS', leaderId, recipientId };
          break;
        }
        const recipient = this._getPlayer(session, recipientId);
        if (!recipient) {
          resultData = { noEffect: true, reason: 'NO_RECIPIENT', leaderId };
          break;
        }
        leader.score = Math.max(0, leader.score - 1);
        leader.stats.pointsLostTotal = (leader.stats.pointsLostTotal || 0) + 1;
        recipient.score += 1;
        resultData = { leaderId, leaderName: leader.name, recipientId, recipientName: recipient.name, tiedLeaders, tiedRecipients };
        break;
      }
      default:
        return { success: false, error: `Reaction Card no soportada: ${cardType}`, statusCode: 400 };
    }

    markUsed();
    this._refreshAwardTracking(session);
    this._syncDerivedPlayerEffects(session);
    if (consumesPendingBackstage) session.backstageCard = null;
    event = { ...event, ...resultData, effectId };
    this._pushEvent(session, event);

    const gameWinner = this._finishGameIfWon(session);
    if (gameWinner) {
      event.gameOver = true;
      event.gameWinner = gameWinner;
    }

    const response = {
      success: true,
      event,
      gameOver: Boolean(gameWinner),
      gameWinner: gameWinner || null,
      session: this._sanitizeSession(session),
      players: session.players.map((p) => ({
        id: p.id, name: p.name, score: p.score, boardPosition: p.boardPosition,
        hype: p.hype ?? 0,
        hypeRoundsLeft: p.hypeRoundsLeft ?? null,
        availableTokens: [...p.availableTokens], stats: { ...p.stats }, effects: { ...p.effects },
      })),
      activeEffects: session.activeEffects,
      alliances: session.alliances,
    };
    this._commitIdempotency(session, 'reaction', idempotencyKey, idemPayload, response);
    return response;
  }

  _allianceCandidates(session, playerId) {
    return session.players
      .filter((p) => p.id !== playerId && !this._getPlayerAlliance(session, p.id))
      .map((p) => p.id);
  }

  /**
   * Una carta de Backstage es una consecuencia de la parada: no se descarta.
   * Si nadie pulsó Continuar antes de la siguiente ronda, se ejecuta sola.
   */
  _settlePendingBackstage(session) {
    const pending = session.backstageCard;
    if (!pending) return;
    const { playerId, cardType } = pending;
    const others = session.players.filter((p) => p.id !== playerId).map((p) => p.id);
    const free = cardType === 'ALLIANCE' ? this._allianceCandidates(session, playerId) : others;
    const targetPlayerId = PARTNER_REQUIRED_CARDS.includes(cardType)
      ? this._stablePick(free.length > 0 ? free : others, `${session.id}:${session.round}:${cardType}:${playerId}`)
      : null;
    const result = this.applyReactionCard(session.id, { sourcePlayerId: playerId, cardType, targetPlayerId });
    if (result.success) {
      session.history[session.history.length - 1].automatic = true;
    } else {
      console.warn(`⚠️ Backstage ${cardType} sin efecto: ${result.error}`);
    }
    session.backstageCard = null;
  }

  resolveCityDecision(sessionId, command = {}, options = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) return { success: false, error: 'Sesión no encontrada', statusCode: 404 };
    if (session.status !== 'playing') {
      return { success: false, error: 'La sesión no está en juego', statusCode: 409 };
    }

    const { playerId, position, choice } = command || {};
    const idempotencyKey = options.idempotencyKey || command.idempotencyKey || null;
    const idemPayload = { playerId, position, choice };
    const idem = this._idempotencyGuard(session, 'city_decision', idempotencyKey, idemPayload);
    if (idem.hit) {
      if (idem.conflict) return { success: false, error: 'Conflicto de idempotencia en city decision', statusCode: 409 };
      return idem.result;
    }

    if (typeof playerId !== 'string' || typeof choice !== 'string' || !Number.isInteger(position)) {
      return { success: false, error: 'Decisión de ciudad inválida', statusCode: 400 };
    }

    const player = this._getPlayer(session, playerId);
    if (!player) return { success: false, error: 'Jugador no encontrado', statusCode: 400 };

    const pending = session.pendingCityDecision;
    // Idempotent replay of already-applied decision.
    if (
      !pending &&
      session.lastCityDecision &&
      session.lastCityDecision.playerId === playerId &&
      session.lastCityDecision.position === position &&
      session.lastCityDecision.choice === choice
    ) {
      const response = {
        success: true,
        result: { ...session.lastCityDecision },
        players: this._mapPlayers(session),
        gameOver: session.status === 'finished',
        gameWinner: session.status === 'finished' ? (session.winner || this._checkWinner(session)) : null,
        session: this._sanitizeSession(session),
      };
      this._commitIdempotency(session, 'city_decision', idempotencyKey, idemPayload, response);
      return response;
    }

    if (!pending) {
      return { success: false, error: 'No hay decisión de ciudad pendiente', statusCode: 409 };
    }
    if (pending.playerId !== playerId || pending.position !== position) {
      return { success: false, error: 'La decisión de ciudad no coincide', statusCode: 409 };
    }
    if (!CITY_CHOICES.includes(choice)) {
      return { success: false, error: 'Opción de ciudad inválida', statusCode: 400 };
    }

    // 'skip' cierra la decisión sin tocar Hype ni puntos.
    let result;
    if (choice === 'teaser') {
      result = applyTeaser(player, session.players.length);
      if (!result.ok) {
        return {
          success: false,
          error: result.reason === 'HYPE_MAX' ? 'El Hype ya está al máximo' : 'No se puede aplicar teaser',
          statusCode: 400,
        };
      }
    } else if (choice === 'release') {
      result = releaseAlbum(player);
      if (!result.ok) {
        return {
          success: false,
          error: result.reason === 'NO_HYPE' ? 'Necesitas Hype para lanzar el disco' : 'No se puede lanzar el disco',
          statusCode: 400,
        };
      }
      player.score += result.fansAwarded;
      player.stats.maxRoundPoints = Math.max(player.stats.maxRoundPoints || 0, result.fansAwarded);
    }

    this._refreshAwardTracking(session);
    const decisionResult = {
      playerId,
      position,
      choice,
      fansAwarded: choice === 'release' ? result.fansAwarded : 0,
      hype: player.hype ?? 0,
      hypeRoundsLeft: player.hypeRoundsLeft ?? null,
    };
    session.lastCityDecision = decisionResult;
    session.pendingCityDecision = null;

    const gameWinner = this._finishGameIfWon(session);
    const response = {
      success: true,
      result: decisionResult,
      players: this._mapPlayers(session),
      gameOver: Boolean(gameWinner),
      gameWinner: gameWinner || null,
      awards: session.awards || [],
      session: this._sanitizeSession(session),
    };
    this._commitIdempotency(session, 'city_decision', idempotencyKey, idemPayload, response);
    return response;
  }

  dissolveAlliance(sessionId, allianceId) {
    const session = this.sessions.get(sessionId);
    if (!session) return { success: false, error: 'Sesión no encontrada', statusCode: 404 };
    const alliance = (session.alliances || []).find((a) => a.id === allianceId);
    if (!alliance) return { success: false, error: 'Alianza no encontrada', statusCode: 404 };
    alliance.status = 'expired';
    alliance.roundsLeft = 0;
    this._syncDerivedPlayerEffects(session);
    return {
      success: true,
      session: this._sanitizeSession(session),
      alliances: session.alliances,
      players: session.players.map((p) => ({ id: p.id, name: p.name, score: p.score, boardPosition: p.boardPosition, availableTokens: [...p.availableTokens], stats: { ...p.stats }, effects: { ...p.effects } })),
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // ⚡ MÉTODOS HELPER PARA POWER CARDS
  // ═══════════════════════════════════════════════════════════════

  /**
   * Obtener estado de combo de un jugador en sesión
   */
  getPlayerComboStatus(sessionId, playerId) {
    const session = this.sessions.get(sessionId);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada' };
    }

    const comboStatus = PowerCardService.getComboStatus(playerId, sessionId);
    const player = session.players.find((p) => p.id === playerId);

    return {
      success: true,
      comboStatus,
      playerStats: player
        ? {
            name: player.name,
            score: player.score,
            combosCompleted: player.stats.combosCompleted,
            powerCardsUsed: player.stats.powerCardsUsed,
          }
        : null,
    };
  }

  /**
   * Obtener inventario de cartas del jugador
   */
  getPlayerPowerCards(playerId) {
    const inventory = PowerCardService.getPlayerInventory(playerId);

    return {
      success: true,
      playerId,
      inventory,
      totalCards: Object.values(inventory).reduce((a, b) => a + b, 0),
    };
  }

  /**
   * Activar power card (llamado desde frontend)
   */
  activatePlayerPowerCard(sessionId, playerId, cardId) {
    const session = this.sessions.get(sessionId);

    if (!session || session.status !== 'playing') {
      return { success: false, error: 'Sesión no activa' };
    }

    const result = PowerCardService.activatePowerCard(playerId, cardId, sessionId);

    return result;
  }

  // ═══════════════════════════════════════════════════════════════
  // MÉTODOS ORIGINALES (sin cambios)
  // ═══════════════════════════════════════════════════════════════

  startGame(sessionId) {
    const session = this.sessions.get(sessionId);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada' };
    }

    if (session.status === 'playing') {
      return { success: false, error: 'El juego ya está en curso' };
    }

    session.status = 'playing';
    session.startedAt = new Date().toISOString();

    console.log(`▶️ Juego iniciado: ${sessionId}`);

    return {
      success: true,
      session: this._sanitizeSession(session),
    };
  }

  async nextRound(sessionId, forcedQuestionType = null) {
    const session = this.sessions.get(sessionId);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada' };
    }

    if (session.status === 'finished') {
      return {
        success: true,
        gameOver: true,
        winner: this._checkWinner(session),
        session: this._sanitizeSession(session),
      };
    }

    if (session.status !== 'playing') {
      return { success: false, error: 'El juego no está en curso' };
    }

    if (session.currentRound) {
      return {
        success: true,
        round: {
          number: session.currentRound.roundNumber,
          track: session.currentRound.track,
          question: session.currentRound.question,
          gameMasterAnswer: {
            correct: session.currentRound._answer.correct,
            trackTitle: session.currentRound._answer.trackTitle,
            trackArtist: session.currentRound._answer.trackArtist,
            acceptableAnswers:
              session.currentRound._answer.acceptableAnswers || [],
          },
        },
      };
    }

    if (session.config?.playMode === 'digital') {
      this._settlePendingBackstage(session);
    }
    // City decision is only valid until the next round starts.
    session.pendingCityDecision = null;

    const winner = this._finishGameIfWon(session);
    if (winner) {
      return {
        success: true,
        gameOver: true,
        winner,
        session: this._sanitizeSession(session),
      };
    }

    if (session.round > 0) {
      this._advanceRoundState(session);
    }
    session.round++;
    // El avance ya cambió de ronda: recalcular estados derivados para que el
    // cliente vea las cartas que empiezan a regir justo en esta ronda.
    this._syncDerivedPlayerEffects(session);

    const normalizeFilterList = (arr) => {
      const list = Array.isArray(arr) ? arr.filter(Boolean) : [];
      if (list.length === 0 || list.includes('ANY')) return ['ANY'];
      return list;
    };

    const genres = normalizeFilterList(session.config.genres);
    const decades = normalizeFilterList(session.config.decades);
    const filters = {
      genres,
      decades,
      // Compat: singular
      genre: this._getRandomFromArray(genres),
      decade: this._getRandomFromArray(decades),
      difficulty: session.config.difficulty,
    };

    // 🔄 Intentar hasta MAX_AUDIO_RETRIES veces para encontrar un track con audio
    const MAX_AUDIO_RETRIES = 3;
    let track = null;
    let audioUrl = null;
    let audioSource = 'deezer';

    for (let attempt = 1; attempt <= MAX_AUDIO_RETRIES; attempt++) {
      const candidate = await this.trackService.getRandomTrack({ ...filters, sessionId });

      if (!candidate) {
        break; // No quedan tracks
      }

      let candidateAudioUrl = candidate.previewUrl || null;
      let candidateAudioSource = candidate.audioSource || 'deezer';

      if (!candidateAudioUrl) {
        try {
          console.log(
            `🎵 [${attempt}/${MAX_AUDIO_RETRIES}] Buscando audio: "${candidate.title}" - ${candidate.artist}`
          );
          const deezerResult = await DeezerService.searchTrack(candidate.title, candidate.artist);
          if (deezerResult && deezerResult.previewUrl) {
            candidateAudioUrl = deezerResult.previewUrl;
            candidateAudioSource = 'deezer';
            console.log(`✅ Audio encontrado en intento ${attempt}`);
          }
        } catch (error) {
          console.error(`❌ Error Deezer (intento ${attempt}):`, error.message);
        }
      }

      track = candidate;
      audioUrl = candidateAudioUrl;
      audioSource = candidateAudioSource;

      if (audioUrl) {
        // ✅ Track con audio encontrado
        break;
      }

      console.warn(
        `⚠️ Intento ${attempt}: sin audio para "${candidate.title}", probando otro track...`
      );
    }

    if (!track) {
      const genreLabel = Array.isArray(session.config?.genres) && !session.config.genres.includes('ANY')
        ? session.config.genres.join(', ')
        : null;
      return {
        success: false,
        error: genreLabel
          ? `No hay tracks disponibles para el género seleccionado (${genreLabel}).`
          : 'No hay tracks disponibles',
      };
    }

    if (!audioUrl) {
      console.warn(
        `⚠️ No se encontró audio después de ${MAX_AUDIO_RETRIES} intentos — continuando sin audio`
      );
    }

    console.log(
      `🎵 Track: "${track.title}" - ${track.artist} (${audioUrl ? audioSource : 'sin audio'})`
    );

    const question = this.questionService.generateQuestion(track, forcedQuestionType);
    const options = this._buildQuestionOptions(question, track);

    // Sin nadie que pueda apostar, la canción empieza directamente.
    const someoneCanBet = session.players.some((p) => p.availableTokens.length > 0 && !p.effects?.isFrozen);

    session.currentRound = {
      roundNumber: session.round,
      trackId: track.id,
      track: {
        id: track.id,
        genre: track.genre,
        decade: track.decade,
        audioUrl: audioUrl,
        audioSource: audioSource,
      },
      question: {
        type: question.type,
        text: question.question,
        icon: question.icon,
        points: question.points,
        hints: question.hints,
        isChallenge: question.isChallenge || false,
        options,
      },
      _answer: {
        correct: question.answer,
        acceptableAnswers: question.acceptableAnswers,
        trackTitle: track.title,
        trackArtist: track.artist,
      },
      bets: {},
      startedAt: new Date().toISOString(),
      status:
        session.config?.playMode === 'digital' && session.round >= 2 && someoneCanBet
          ? 'betting'
          : 'playing',
    };

    session.usedTrackIds.push(track.id);

    console.log(`🎵 Ronda ${session.round}: ${track.title}`);
    console.log(`   Pregunta: ${question.type} (${question.points} pts base)`);

    return {
      success: true,
      round: {
        number: session.round,
        track: session.currentRound.track,
        question: session.currentRound.question,
        gameMasterAnswer: {
          correct: session.currentRound._answer?.correct,
          trackTitle: session.currentRound._answer?.trackTitle,
          trackArtist: session.currentRound._answer?.trackArtist,
          acceptableAnswers: session.currentRound._answer?.acceptableAnswers || [],
        },
      },
      // Efectos canónicos para que Expo vuelva a hidratar STOP-BLAST/DUEL/freeze
      // después de cada cambio de ronda (si no, la UI conserva estados obsoletos).
      session: this._sanitizeSession(session),
      activeEffects: session.activeEffects,
      players: session.players.map((p) => ({
        id: p.id, name: p.name, score: p.score, boardPosition: p.boardPosition,
        hype: p.hype ?? 0,
        hypeRoundsLeft: p.hypeRoundsLeft ?? null,
        availableTokens: [...p.availableTokens], stats: { ...p.stats }, effects: { ...p.effects },
      })),
    };
  }

  startRound(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return { success: false, error: 'Sesión no encontrada' };
    }
    if (session.status !== 'playing') {
      return { success: false, error: 'El juego no está en curso' };
    }
    if (!session.currentRound) {
      return { success: false, error: 'No hay ronda activa' };
    }

    const round = session.currentRound;
    if (round.status === 'playing') {
      return {
        success: true,
        alreadyPlaying: true,
        round: { number: round.roundNumber, status: round.status },
        session: this._sanitizeSession(session),
      };
    }
    if (round.status !== 'betting') {
      return { success: false, error: 'La ronda no está en sala de espera' };
    }

    round.status = 'playing';
    round.startedAt = new Date().toISOString();

    return {
      success: true,
      round: {
        number: round.roundNumber,
        status: round.status,
        track: round.track,
        question: round.question,
      },
      session: this._sanitizeSession(session),
    };
  }

  _buildQuestionOptions(question, track) {
    const type = question?.type;
    const correct = question?.answer;
    if (!correct) return [];

    const shuffle = (arr) => {
      const a = [...arr];
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const uniq = (arr) => [...new Set(arr.filter(Boolean).map((x) => String(x)))];
    const pickDistractors = (pool, n) => shuffle(uniq(pool).filter((x) => x.toLowerCase() !== String(correct).toLowerCase())).slice(0, n);

    let distractors = [];
    const allTracks = typeof this.trackService?.getAllTracks === 'function' ? this.trackService.getAllTracks() : (this.trackService?.tracks || []);

    if (type === 'artist') {
      distractors = pickDistractors(allTracks.map((t) => t.artist), 2);
    } else if (type === 'song') {
      distractors = pickDistractors(allTracks.map((t) => t.title), 2);
    } else if (type === 'decade') {
      const decades = ['1960s','1970s','1980s','1990s','2000s','2010s','2020s'];
      distractors = pickDistractors(decades, 2);
    } else if (type === 'year') {
      const y = parseInt(track?.year, 10);
      const pool = Number.isFinite(y) ? [y-1,y+1,y-2,y+2,y+3,y-3].map(String) : [];
      distractors = pickDistractors(pool, 2);
    } else if (type === 'lyrics') {
      // no reliable distractors; fallback to manual mode
      return [];
    } else if (type === 'challenge') {
      return [];
    } else {
      distractors = pickDistractors(allTracks.map((t) => t.artist), 2);
    }

    if (distractors.length < 2) return []; // fallback to manual if not enough options
    const options = shuffle([String(correct), ...distractors]).slice(0, 3);
    const labels = ['A', 'B', 'C'];
    return options.map((text, i) => ({ id: labels[i], text }));
  }

  /** Respuestas de la ronda, de la más rápida a la más lenta. Gana la primera correcta. */
  answersInOrder(round) {
    return Object.values(round?.answers || {}).sort((a, b) => (a.atMs || 0) - (b.atMs || 0));
  }

  submitPlayerAnswer(sessionId, playerId, { optionId, text, receivedAt = Date.now() } = {}) {
    const session = this.sessions.get(sessionId);
    if (!session || !session.currentRound) {
      return { success: false, error: 'No hay ronda activa' };
    }
    const round = session.currentRound;
    if (round.status === 'betting') {
      return { success: false, error: 'La ronda está en sala de espera' };
    }
    if (round.status === 'resolved') {
      return { success: false, error: 'La ronda ya fue resuelta' };
    }
    const player = session.players.find((p) => p.id === playerId);
    if (!player) return { success: false, error: 'Jugador no encontrado' };

    round.answers = round.answers || {};
    if (round.answers[playerId]) {
      return { success: false, error: 'Ya respondiste esta ronda', alreadyAnswered: true };
    }
    const eligibility = this._getRevealEligibility(session, playerId);
    if (!eligibility.eligible) {
      return { success: false, error: 'No puedes responder esta ronda', reason: eligibility.reason };
    }

    const options = round.question?.options || [];
    const selected = options.find((o) => o.id === optionId) || options.find((o) => String(o.text).toLowerCase() === String(text || '').toLowerCase());
    if (!selected) {
      return { success: false, error: 'Opción inválida' };
    }

    const answer = round._answer || {};
    const acceptable = new Set((answer.acceptableAnswers || [answer.correct]).filter(Boolean).map((x) => String(x).toLowerCase().trim()));
    const isCorrect = acceptable.has(String(selected.text).toLowerCase().trim());

    round.answers[playerId] = {
      playerId,
      optionId: selected.id,
      text: selected.text,
      isCorrect,
      answeredAt: new Date(receivedAt).toISOString(),
      atMs: receivedAt,
      // Lo que tardó desde que la pregunta salió en pantalla.
      elapsedMs: Math.max(0, receivedAt - Date.parse(round.startedAt)),
    };

    const answersSnapshot = this.answersInOrder(round);
    // Players blocked by a card (freeze, duel, stop blast) cannot answer, so never wait for them.
    const pendingPlayers = session.players.filter(
      (p) => !round.answers[p.id] && this._getRevealEligibility(session, p.id).eligible,
    ).length;

    if (pendingPlayers > 0) {
      return {
        success: true,
        correct: isCorrect,
        roundResolved: false,
        playerId,
        optionId: selected.id,
        answers: answersSnapshot,
        pendingPlayers,
        session: this._sanitizeSession(session),
      };
    }

    // Todos respondieron: resolver la ronda. Gana la primera respuesta correcta (por tiempo).
    const firstCorrect = answersSnapshot.find((a) => a.isCorrect);
    const winnerId = firstCorrect?.playerId || null;
    const reveal = this.revealAnswer(sessionId, winnerId, {}, {});
    if (!reveal.success) {
      // rollback answer mark if reveal failed (should be rare)
      delete round.answers[playerId];
      return reveal;
    }
    return {
      success: true,
      correct: isCorrect,
      roundResolved: true,
      winnerId,
      optionId: selected.id,
      pointsAwarded: reveal.results?.pointsAwarded || 0,
      answers: answersSnapshot,
      session: reveal.session,
      results: reveal.results,
      gameOver: reveal.gameOver || false,
      winner: reveal.winner || null,
      awards: reveal.awards || null,
    };
  }

  placeBet(sessionId, playerId, tokenValue) {
    const session = this.sessions.get(sessionId);

    if (!session || !session.currentRound) {
      return { success: false, error: 'No hay ronda activa' };
    }

    if (session.config?.playMode === 'digital' && session.currentRound.status !== 'betting') {
      return { success: false, error: 'Las apuestas solo se permiten en la sala de espera' };
    }

    const player = session.players.find((p) => p.id === playerId);
    if (!player) {
      return { success: false, error: 'Jugador no encontrado' };
    }

    if (session.currentRound.bets[playerId]) {
      return { success: false, error: 'El jugador ya apostó en esta ronda' };
    }

    if (!Number.isInteger(tokenValue)) {
      return { success: false, error: 'El valor de apuesta debe ser un token válido' };
    }

    // "No apostar" (solo decisión explícita): no consume token.
    if (tokenValue === 0) {
      if (session.config?.playMode !== 'digital' || session.currentRound.status !== 'betting') {
        return { success: false, error: 'No apostar solo está disponible en la sala de espera' };
      }
      session.currentRound.bets[playerId] = {
        tokenValue: 0,
        usedAt: new Date().toISOString(),
      };
      return {
        success: true,
        bet: { tokens: 0, multiplier: 0 },
        playerTokens: player.availableTokens.length,
      };
    }

    if (!player.availableTokens.includes(tokenValue)) {
      console.log(`❌ Token +${tokenValue} no disponible para ${player.name}`);
      console.log(`   Tokens disponibles: [${player.availableTokens.join(', ')}]`);
      return {
        success: false,
        error: `Token +${tokenValue} ya fue usado`,
        availableTokens: player.availableTokens,
      };
    }

    console.log(`🪙 ${player.name} usa token +${tokenValue}`);
    console.log(`   Tokens antes: [${player.availableTokens.join(', ')}]`);

    player.availableTokens = player.availableTokens.filter((t) => t !== tokenValue);
    player.stats.tokensUsed.push(tokenValue);
    player.stats.tokensBet = (player.stats.tokensBet || 0) + tokenValue;

    console.log(`   Tokens después: [${player.availableTokens.join(', ')}]`);

    session.currentRound.bets[playerId] = {
      tokenValue: tokenValue,
      usedAt: new Date().toISOString(),
    };

    return {
      success: true,
      bet: {
        tokens: tokenValue, // ✅ CORREGIDO: nombre correcto para frontend
        multiplier: tokenValue,
      },
      playerTokens: player.availableTokens.length, // ✅ CORREGIDO: devolver número, no array
    };
  }

  usePowerCard(sessionId, playerId, cardId, targetPlayerId = null) {
    const session = this.sessions.get(sessionId);

    if (!session || session.status !== 'playing') {
      return { success: false, error: 'Sesión no activa' };
    }

    const player = session.players.find((p) => p.id === playerId);
    if (!player) {
      return { success: false, error: 'Jugador no encontrado' };
    }

    let card;
    try {
      card = PowerCardService.getPowerCardById(cardId);
    } catch (error) {
      return { success: false, error: 'Power Card no encontrada' };
    }

    const inventory = PowerCardService.getPlayerInventory(playerId, sessionId);
    if (!inventory[cardId] || inventory[cardId] < 1) {
      return { success: false, error: 'El jugador no tiene esta Power Card' };
    }

    console.log(`⚡ ${player.name} usa: ${card.type}`);

    if (card.type === 'festival') {
      PowerCardService.removeCardFromInventory(playerId, cardId, sessionId);
      player.stats.cardsUsed = player.stats.cardsUsed || {};
      player.stats.cardsUsed['FESTIVAL'] = (player.stats.cardsUsed['FESTIVAL'] || 0) + 1;
      session.players.forEach((p) => {
        p.score += 1;
      });
      this._refreshAwardTracking(session);
      const affected = session.players.map((p) => ({ id: p.id, name: p.name, score: p.score }));
      console.log(`🎪 FESTIVAL: +1 a todos (${session.players.length} jugadores)`);
      return {
        success: true,
        cardId,
        cardType: card.type,
        message: `🎪 ¡Festival! Todos los jugadores +1 pt`,
        effect: 'festival',
        affected,
      };
    }

    if (card.type === 'replay') {
      const activation = PowerCardService.activatePowerCard(playerId, cardId, sessionId);
      if (!activation.success) {
        console.warn(`⚠️ REPLAY activation failed: ${activation.error}`);
        return activation;
      } else {
        console.log(`⚡ REPLAY activado para ${player.name} — próxima respuesta x2`);
      }
      return {
        success: true,
        cardId,
        cardType: card.type,
        message: `⚡ REPLAY activado — próxima respuesta x2`,
        effect: 'replay',
      };
    }

    if (card.type === 'double_platinum') {
      PowerCardService.removeCardFromInventory(playerId, cardId, sessionId);
      session.doublePlatinumActive = true;
      console.log(
        `💿 DOUBLE PLATINUM activado por ${player.name} — próxima ronda vale x2 para todos`
      );
      return {
        success: true,
        cardId,
        cardType: card.type,
        message: `💿 DOUBLE PLATINUM — la próxima respuesta correcta vale x2`,
        effect: 'double_platinum',
      };
    }

    return {
      success: false,
      error: `La Power Card ${card.type} no se puede activar desde el inventario`,
    };
  }

  activateDoublePlatinum(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'playing') {
      return { success: false, error: 'Sesión no activa' };
    }
    session.doublePlatinumActive = true;
    return { success: true, active: true };
  }

  _buildAwards(session) {
    const ranked = [...session.players].sort(
      (a, b) =>
        b.score - a.score ||
        b.boardPosition - a.boardPosition ||
        String(a.id).localeCompare(String(b.id)),
    );
    const rankById = new Map(ranked.map((p, i) => [p.id, i + 1]));
    ranked.forEach((p) => {
      if (p.stats.rankAtHalf === null || p.stats.rankAtHalf === undefined) {
        p.stats.rankAtHalf = rankById.get(p.id);
      }
    });

    const maxScore = Math.max(...session.players.map((p) => p.score), 0);
    const stats = session.players.map((p) => ({
      playerId: p.id,
      finalPoints: p.score,
      finalRank: rankById.get(p.id),
      correctAnswers: p.stats.correctAnswers || 0,
      combos: p.stats.combosCompleted || 0,
      tokensBet: p.stats.tokensBet || 0,
      betPointsWon: p.stats.betPointsWon || 0,
      betPointsLost: p.stats.betPointsLost || 0,
      maxRoundPoints: p.stats.maxRoundPoints || 0,
      pointsLostTotal: p.stats.pointsLostTotal || 0,
      pointsStolenByMe: p.stats.pointsStolenByMe || 0,
      pointsStolenFromMe: p.stats.pointsStolenFromMe || 0,
      roundsFrozen: p.stats.roundsFrozen || 0,
      duelsWon: p.stats.duelsWon || 0,
      rankAtHalf: p.stats.rankAtHalf || rankById.get(p.id),
      wasFirstAtSomePoint: Boolean(p.stats.wasFirstAtSomePoint || p.score === maxScore),
      cardsUsed: p.stats.cardsUsed || {},
      cardsReceived: p.stats.cardsReceived || {},
      replayFailed: p.stats.replayFailed || 0,
      wonViaBSide: p.stats.wonViaBSide || 0,
      pointsGainedFromOthers: p.stats.pointsGainedFromOthers || 0,
    }));

    return assignAwards(stats);
  }

  finalizeSession(sessionId, options = {}) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return { success: false, error: 'Sesión no encontrada' };
    }

    const reason = options.reason || 'manual';

    if (session.status === 'finished') {
      if (!Array.isArray(session.awards) || session.awards.length === 0) {
        session.awards = this._buildAwards(session);
      }
      return {
        success: true,
        session: this._sanitizeSession(session),
        alreadyFinished: true,
      };
    }

    if (session.status !== 'playing' && session.status !== 'created') {
      return { success: false, error: 'Sesión no activa' };
    }

    // Canonical winner: score/board winner if present, otherwise leader on time expiry/manual finish.
    let winner = this._checkWinner(session);
    if (!winner && session.players.length > 0) {
      const [leader] = [...session.players].sort(
        (left, right) =>
          right.score - left.score || right.boardPosition - left.boardPosition,
      );
      winner = {
        id: leader.id,
        name: leader.name,
        score: leader.score,
        boardPosition: leader.boardPosition,
        stats: leader.stats,
        gameOver: true,
        isCandidate: false,
      };
    }

    session.status = 'finished';
    session.endedAt = new Date().toISOString();
    session.endReason = reason;
    session.winner = winner;
    session.pendingCityDecision = null;
    session.backstageCard = null;

    // Stop timer state canonically.
    if (session.timer) {
      session.timer.isPaused = true;
      session.timer.pausedAt = session.endedAt;
      session.timer.remainingMs = 0;
    }
    session.timeRemaining = 0;
    this._refreshAwardTracking(session);
    session.awards = this._buildAwards(session);

    return {
      success: true,
      session: this._sanitizeSession(session),
      gameOver: true,
      gameWinner: winner,
      reason,
      awards: session.awards,
    };
  }

  getStatus(sessionId) {
    const session = this.sessions.get(sessionId);

    if (!session) {
      return { success: false, error: 'Sesión no encontrada' };
    }

    return {
      success: true,
      session: this._sanitizeSession(session),
    };
  }

  getAllSessions() {
    const sessions = [];
    this.sessions.forEach((session, id) => {
      sessions.push({
        id,
        status: session.status,
        players: session.players.length,
        round: session.round,
        createdAt: session.createdAt,
      });
    });
    return sessions;
  }

  deleteSession(sessionId) {
    const deleted = this.sessions.delete(sessionId);
    if (deleted) {
      PowerCardService.clearSessionData(sessionId);
      if (typeof this.trackService.resetUsedTracks === 'function') {
        this.trackService.resetUsedTracks(sessionId);
      }
    }
    return { success: deleted };
  }

  cleanupOldSessions() {
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
    let cleaned = 0;

    this.sessions.forEach((session, id) => {
      const createdAt = new Date(session.createdAt).getTime();
      if (createdAt < twoHoursAgo) {
        this.sessions.delete(id);
        cleaned++;
      }
    });

    return { cleaned };
  }

  _generateSessionId() {
    return 'game_' + Math.random().toString(36).substring(2, 9);
  }

  _getRandomFromArray(arr) {
    if (!arr || arr.length === 0) return 'ANY';
    if (arr.includes('ANY')) return 'ANY';
    return arr[Math.floor(Math.random() * arr.length)];
  }

  _generateDefaultWorldTourRoutes(playerIds) {
    const acts = ['act1_underground','act2_theBuzz','act3_goingGlobal','act4_headliner'];
    const tileTypes = ['concert','festival','rival_band','sold_out'];
    const cities = ['nyc','london','tokyo','paris','berlin','miami','seoul','rio','sydney','madrid','rome','lagos','cairo','mexico_city','toronto','buenos_aires','stockholm','mumbai','chicago','la','amsterdam','lisbon'];
    const makeRoute = () => {
      const tiles = [];
      tiles.push({ position:0, cityId:'nyc', emoji:'🗽', tileType:'concert', act:'act1_underground', isStart:true, isFinish:false });
      for (let i=1;i<=20;i++){
        const act = acts[Math.floor((i-1)/5)] || 'act4_headliner';
        tiles.push({ position:i, cityId:cities[(i-1)%cities.length], emoji:'🎵', tileType: tileTypes[(i-1)%tileTypes.length], act, isStart:false, isFinish:false });
      }
      tiles.push({ position:21, cityId:'world', emoji:'🌎', tileType:'concert', act:'act4_headliner', isStart:false, isFinish:true });
      return tiles;
    };
    const routes = {};
    for (const pid of playerIds) routes[pid] = makeRoute();
    return routes;
  }

  _isValidWorldTourRoutes(routes, playerIds) {
    if (
      !routes ||
      typeof routes !== 'object' ||
      Array.isArray(routes) ||
      Object.keys(routes).length !== playerIds.length
    ) {
      return false;
    }

    const tileTypes = new Set([
      'concert',
      'festival',
      'rival_band',
      'sold_out',
    ]);
    const acts = new Set([
      'act1_underground',
      'act2_theBuzz',
      'act3_goingGlobal',
      'act4_headliner',
    ]);

    return playerIds.every((playerId) => {
      const route = routes[playerId];
      return (
        Array.isArray(route) &&
        route.length === 22 &&
        route.every(
          (tile, position) =>
            tile &&
            tile.position === position &&
            typeof tile.cityId === 'string' &&
            typeof tile.emoji === 'string' &&
            tileTypes.has(tile.tileType) &&
            acts.has(tile.act) &&
            tile.isStart === (position === 0) &&
            tile.isFinish === (position === 21),
        )
      );
    });
  }

  _checkWinner(session) {
    // Legacy exception: sessions without saved targetScore normalize to 22.
    const scoreToWin = Number.isFinite(Number(session.config?.targetScore))
      ? Number(session.config.targetScore)
      : 22;
    const finisher = session.players.some((player) => player.boardPosition >= 21);
    const scoreWinner = session.players.some((player) => player.score >= scoreToWin);
    if (!finisher && !scoreWinner) return null;

    const [winner] = [...session.players].sort(
      (left, right) =>
        right.score - left.score || right.boardPosition - left.boardPosition,
    );

    const reachedScoreTarget = winner.score >= scoreToWin;
    const gameOver = reachedScoreTarget || finisher;
    const isCandidate = !reachedScoreTarget && winner.score === scoreToWin - 1;

    return {
      id: winner.id,
      name: winner.name,
      score: winner.score,
      boardPosition: winner.boardPosition,
      stats: winner.stats,
      gameOver,
      isCandidate,
    };
  }

  _finishGameIfWon(session) {
    const gameWinner = this._checkWinner(session);
    if (!gameWinner || !gameWinner.gameOver) return null;
    session.status = 'finished';
    session.pendingCityDecision = null;
    session.backstageCard = null;
    this._refreshAwardTracking(session);
    session.awards = this._buildAwards(session);
    return gameWinner;
  }

  _sanitizeSession(session) {
    const sanitized = JSON.parse(JSON.stringify(session));
    delete sanitized.capabilityToken;
    delete sanitized.capabilityTokenHash;
    delete sanitized.processedIdempotencyKeys;
    delete sanitized.backstageDeck;
    delete sanitized.lastBackstageCard;

    if (sanitized.currentRound) {
      delete sanitized.currentRound._answer;
    }

    return sanitized;
  }
}

module.exports = GameSessionService;
