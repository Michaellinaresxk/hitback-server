const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');

class SyncRoomState {
  constructor({ roomRepository, sessionGateway }) {
    this.roomRepository = roomRepository;
    this.sessionGateway = sessionGateway;
  }

  async execute({ sessionId, roomCode, role, playerId }) {
    const room = this.roomRepository.findByCodeOrSessionId(roomCode || sessionId);
    if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');

    const session = await this.sessionGateway.getSession(room.sessionId);
    if (!session) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session not found');

    if (role === 'gm') return { room, session, state: this.sessionGateway.buildGmState(session, room) };
    if (role === 'player') {
      if (!playerId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'playerId required');
      return { room, session, state: this.sessionGateway.buildPlayerState(session, room, playerId) };
    }
    return { room, session, state: this.sessionGateway.buildPublicState(session, room) };
  }
}

module.exports = SyncRoomState;
