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
      status: safe.status,
      mode: safe.mode,
      gmPlayerId: safe.gmPlayerId || null,
      config: {
        playMode: safe.config?.playMode,
        targetScore: safe.config?.targetScore,
        timeLimit: safe.config?.timeLimit,
        hypeEnabled: Boolean(safe.config?.hypeEnabled),
      },
      round: safe.round,
      players: (safe.players || []).map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        boardPosition: p.boardPosition,
        hype: p.hype,
        isFrozen: Boolean(p.effects?.isFrozen),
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
                { playerId: a.playerId, answeredAt: a.answeredAt, isCorrect: a.isCorrect, optionId: a.optionId },
              ])
            ),
          }
        : null,
      timer: safe.timer || null,
      pendingCityDecision: safe.pendingCityDecision || null,
      lastCityDecision: safe.lastCityDecision || null,
      backstageCard: safe.backstageCard || null,
      worldTourRoutes: safe.worldTourRoutes || null,
      hype: {
        max: 5,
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
      backstageCard: safe.backstageCard || null,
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
