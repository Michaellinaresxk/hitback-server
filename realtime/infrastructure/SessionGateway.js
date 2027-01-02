const { HYPE_MAX } = require('../../constants/hype');
const { BACKSTAGE_INTERVAL } = require('../../constants/backstage');

/** Last Reaction Card applied in the current round, so every screen can show what it did. */
function findLastReaction(session) {
  const entry = [...(session.history || [])].reverse().find((e) => e?.type === 'REACTION_CARD');
  if (!entry) return null;
  const round = session.round || 0;
  if (!entry.automatic) return entry.round === round ? entry : null;
  // Una carta que se ejecutó sola al pasar de ronda se cuenta en la ronda que empieza, hasta que se resuelve.
  return entry.round + 1 === round && session.currentRound ? entry : null;
}

function findAlliancePartnerId(session, playerId) {
  const alliance = (session.alliances || []).find(
    (a) => a.status === 'active' && (a.player1Id === playerId || a.player2Id === playerId),
  );
  if (!alliance) return null;
  return alliance.player1Id === playerId ? alliance.player2Id : alliance.player1Id;
}

class SessionGateway {
  constructor(gameSessionService) {
    this.gameSessionService = gameSessionService;
  }

  async getSession(sessionId) {
    if (!sessionId) return null;
    return this.gameSessionService.getSession(sessionId);
  }

  verifyGmToken(sessionId, token) {
    return this.gameSessionService.verifyCapability(sessionId, token);
  }

  sanitizeSession(session) {
    if (!session) return null;
    if (typeof this.gameSessionService._sanitizeSession === 'function') {
      return this.gameSessionService._sanitizeSession(session);
    }
    const { capabilityTokenHash, capabilityToken, ...rest } = session;
    return rest;
  }

  buildPublicState(session, room) {
    const safe = this.sanitizeSession(session);
    if (!safe) return null;
    return {
      sessionId: safe.id,
      roomCode: room.roomCode,
      language: room.language,
      status: safe.status,
      mode: safe.mode,
      gmPlayerId: safe.gmPlayerId || null,
      config: {
        playMode: safe.config?.playMode,
        targetScore: safe.config?.targetScore,
        timeLimit: safe.config?.timeLimit,
        hypeEnabled: Boolean(safe.config?.hypeEnabled),
        backstageInterval: safe.config?.backstageInterval || BACKSTAGE_INTERVAL,
      },
      round: safe.round,
      players: (safe.players || []).map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        boardPosition: p.boardPosition,
        hype: p.hype,
        isFrozen: Boolean(p.effects?.isFrozen),
        effects: { ...(p.effects || {}), alliancePartnerId: findAlliancePartnerId(safe, p.id) },
        connected:
          (safe.gmPlayerId === p.id ? Boolean(room.gm?.connected) : false) ||
          room.getPlayer(p.id)?.connected ||
          false,
        availableTokens: Array.isArray(p.availableTokens) ? [...p.availableTokens] : [],
      })),
      currentRound: safe.currentRound
        ? {
            roundNumber: safe.currentRound.roundNumber,
            status: safe.currentRound.status,
            question: safe.currentRound.status === 'betting' ? null : safe.currentRound.question,
            track:
              safe.currentRound.status === 'betting'
                ? null
                : safe.currentRound.track
                  ? {
                      id: safe.currentRound.track.id,
                      title: safe.currentRound.track.title,
                      artist: safe.currentRound.track.artist,
                      audioUrl: safe.currentRound.track.audioUrl || null,
                      audioSource: safe.currentRound.track.audioSource || null,
                    }
                  : null,
            bets: safe.currentRound.bets || {},
            answers: Object.fromEntries(
              Object.values(safe.currentRound.answers || {}).map((a) => [
                a.playerId,
                { playerId: a.playerId, answeredAt: a.answeredAt },
              ])
            ),
          }
        : null,
      timer: safe.timer || null,
      pendingCityDecision: safe.pendingCityDecision || null,
      lastCityDecision: safe.lastCityDecision || null,
      // Con las personas afectadas y el titular, para poder mostrar la portada.
      backstageCard: safe.backstageCard
        ? {
            ...safe.backstageCard,
            ...this.gameSessionService.describeReactionCard(safe, safe.backstageCard.cardType, safe.backstageCard.playerId),
          }
        : null,
      lastReaction: findLastReaction(safe),
      awards: safe.awards || [],
      bSide: safe.bSide || null,
      worldTourRoutes: safe.worldTourRoutes || null,
      hype: {
        max: HYPE_MAX,
        // rewards are config-level; expose for UI
        rewards: safe.config?.hypeRewards || [],
      },
      buzz: room.buzzWindow ? {
        roundId: room.buzzWindow.roundId,
        open: !room.buzzWindow.closed && Date.now() >= room.buzzWindow.openAt && Date.now() <= room.buzzWindow.closeAt,
        openAt: room.buzzWindow.openAt,
        closeAt: room.buzzWindow.closeAt,
        closed: room.buzzWindow.closed,
        ranking: room.getBuzzRanking(room.buzzWindow.roundId),
      } : null,
    };
  }

  /** What every screen learns about an answer. Nothing about who was right until the round resolves. */
  buildAnswerResult({ room, session, result, playerId = null, optionId = null, answers = [] }) {
    const base = {
      sessionId: room.sessionId,
      roomCode: room.roomCode,
      roundNumber: session?.round,
      playerId,
      playerName: (session?.players || []).find((p) => p.id === playerId)?.name || null,
      roundResolved: Boolean(result.roundResolved),
      winnerId: null,
      pointsAwarded: 0,
      gameOver: false,
      answers: [],
    };
    if (!result.roundResolved) return base;
    const { results = {} } = result;
    return {
      ...base,
      optionId,
      correct: answers.find((a) => a.playerId === playerId)?.isCorrect ?? null,
      winnerId: result.winnerId || null,
      pointsAwarded: results.pointsAwarded || 0,
      gameOver: Boolean(result.gameOver || results.gameOver),
      answers,
      solution: {
        answer: results.correctAnswer ?? null,
        title: results.trackInfo?.title ?? null,
        artist: results.trackInfo?.artist ?? null,
      },
      bonuses: results.scoreModifiers || [],
    };
  }

  buildGmState(session, room) {
    const safe = this.sanitizeSession(session);
    if (!safe) return null;
    return {
      ...this.buildPublicState(session, room),
      // GM gets full sanitized session fields useful for control
      playersDetailed: safe.players,
      currentRound: safe.currentRound,
      alliances: safe.alliances || [],
      activeEffects: safe.activeEffects || [],
    };
  }

  buildPlayerState(session, room, playerId) {
    const pub = this.buildPublicState(session, room);
    if (!pub) return null;
    const safe = this.sanitizeSession(session);
    const me = (safe.players || []).find((p) => p.id === playerId) || null;
    return {
      ...pub,
      me,
    };
  }
}

module.exports = SessionGateway;
