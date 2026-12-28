const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');
const { assertCanBuzz } = require('../../domain/BuzzRules');

class RegisterBuzzPress {
  constructor({ roomRepository, sessionGateway }) {
    this.roomRepository = roomRepository;
    this.sessionGateway = sessionGateway;
  }

  async execute({ sessionId, roundId, playerId, clientPressedAt = null }) {
    if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'sessionId required');
    if (!roundId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'roundId required');
    if (!playerId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'playerId required');

    const room = this.roomRepository.getBySessionId(sessionId);
    if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');
    const session = await this.sessionGateway.getSession(sessionId);
    if (!session) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session not found');

    const now = Date.now();
    assertCanBuzz({ room, session, playerId, roundId, now });

    const entry = room.registerBuzz({ playerId, roundId, clientPressedAt, now });
    return {
      room,
      session,
      entry,
      ranking: room.getBuzzRanking(roundId),
      window: room.buzzWindow,
    };
  }
}

module.exports = RegisterBuzzPress;
