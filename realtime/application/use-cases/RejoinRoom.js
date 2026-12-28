const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');
const { verifyTokenHash } = require('../../infrastructure/TokenService');

class RejoinRoom {
  constructor({ joinRoom }) {
    this.joinRoom = joinRoom;
  }

  async execute(payload) {
    // Rejoin is join with required token for player/display when previously issued.
    // JoinRoom already validates tokens when present.
    const result = await this.joinRoom.execute(payload);
    return { ...result, rejoined: true };
  }
}

module.exports = RejoinRoom;
