const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');

class CloseBuzzWindow {
  constructor({ roomRepository, sessionGateway }) {
    this.roomRepository = roomRepository;
    this.sessionGateway = sessionGateway;
  }

  async execute({ sessionId, roundId }) {
    if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'sessionId required');
    const room = this.roomRepository.getBySessionId(sessionId);
    if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');
    const session = await this.sessionGateway.getSession(sessionId);
    if (!session) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session not found');

    const window = room.closeBuzzWindow({ roundId, now: Date.now() });
    if (!window) throw new RealtimeError(ErrorCodes.BUZZ_CLOSED, 'No buzz window to close');
    return { room, session, window, ranking: room.getBuzzRanking(window.roundId) };
  }
}

module.exports = CloseBuzzWindow;
