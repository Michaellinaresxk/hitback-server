const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');

class OpenBuzzWindow {
  constructor({ roomRepository, sessionGateway }) {
    this.roomRepository = roomRepository;
    this.sessionGateway = sessionGateway;
  }

  async execute({ sessionId, roundId, windowMs = 15000 }) {
    if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'sessionId required');
    if (!roundId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'roundId required');
    const room = this.roomRepository.getBySessionId(sessionId);
    if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');

    // Ensure session exists (source of truth)
    const session = await this.sessionGateway.getSession(sessionId);
    if (!session) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session not found');

    const window = room.openBuzzWindow({ roundId, windowMs, now: Date.now() });
    return { room, session, window, ranking: room.getBuzzRanking(roundId) };
  }
}

module.exports = OpenBuzzWindow;
