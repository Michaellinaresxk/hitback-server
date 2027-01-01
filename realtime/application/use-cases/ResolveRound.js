const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');
const { persistMutation } = require('../../../routes/gameSession');

class ResolveRound {
  constructor({ roomRepository, sessionGateway }) {
    this.roomRepository = roomRepository;
    this.sessionGateway = sessionGateway;
  }

  async execute({ sessionId, roundId, winnerId = null, scoreModifiers = {}, usePowerCard = null, idempotencyKey = null }) {
    if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'sessionId required');
    const room = this.roomRepository.getBySessionId(sessionId);
    if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');

    const session = await this.sessionGateway.getSession(sessionId);
    if (!session) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session not found');

    // Optional guard: if roundId provided, make sure it matches current round context when possible.
    // (session.currentRound may be null after reveal; don't hard-fail on mismatch for MVP.)

    // Closing a round early (somebody lost their connection) keeps what was already answered.
    const { gameSessionService } = this.sessionGateway;
    const answers = gameSessionService.answersInOrder(session.currentRound);
    const resolvedWinnerId = winnerId || answers.find((a) => a.isCorrect)?.playerId || null;

    const result = await persistMutation(sessionId, () =>
      gameSessionService.revealAnswer(sessionId, resolvedWinnerId, scoreModifiers, {
        idempotencyKey: idempotencyKey || undefined,
      })
    );

    if (!result?.success) {
      const err = new RealtimeError(
        result?.statusCode === 409 ? 'CONFLICT' : ErrorCodes.INVALID_PAYLOAD,
        result?.error || 'Could not resolve round',
        { result }
      );
      err.statusCode = result?.statusCode;
      throw err;
    }

    // After mutation, session in memory is updated. Refresh state.
    const updatedSession = await this.sessionGateway.getSession(sessionId);
    // Close buzz window if still open for this round.
    if (room.buzzWindow && (!roundId || room.buzzWindow.roundId === roundId) && !room.buzzWindow.closed) {
      room.closeBuzzWindow({ roundId: room.buzzWindow.roundId, now: Date.now() });
    } else {
      room.nextStateVersion();
    }

    return {
      room,
      session: updatedSession,
      result,
      answerResult: this.sessionGateway.buildAnswerResult({
        room, session: updatedSession, answers, result: { ...result, roundResolved: true, winnerId: resolvedWinnerId },
      }),
      publicState: this.sessionGateway.buildPublicState(updatedSession, room),
      gmState: this.sessionGateway.buildGmState(updatedSession, room),
    };
  }
}

module.exports = ResolveRound;
