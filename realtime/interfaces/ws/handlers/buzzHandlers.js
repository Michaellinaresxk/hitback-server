const { RealtimeError, ErrorCodes } = require('../../../domain/RealtimeErrors');

function ackError(callback, error) {
  const payload = {
    success: false,
    error: {
      code: error.code || ErrorCodes.UNKNOWN_EVENT,
      message: error.message || 'Unexpected error',
      details: error.details,
    },
  };
  if (typeof callback === 'function') callback(payload);
  return payload;
}
function ackOk(callback, payload = {}) {
  const res = { success: true, ...payload };
  if (typeof callback === 'function') callback(res);
  return res;
}

function registerBuzzHandlers({ io, socket, roomRepository, sessionGateway, openBuzzWindow, registerBuzzPress, closeBuzzWindow }) {
  function requireGm() {
    if (socket.data?.role !== 'gm') {
      throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
    }
    if (!socket.data?.sessionId) {
      throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Join room first');
    }
  }
  function requirePlayer() {
    if (socket.data?.role !== 'player') {
      throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Player role required');
    }
    if (!socket.data?.sessionId || !socket.data?.playerId) {
      throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Join room first');
    }
  }

  socket.on('gm:buzz_open', async (payload = {}, callback) => {
    try {
      requireGm();
      const { room, window, ranking } = await openBuzzWindow.execute({
        sessionId: socket.data.sessionId,
        roundId: payload.roundId || `round_${Date.now()}`,
        windowMs: payload.windowMs ?? 15000,
      });

      io.to(`room:${room.roomCode}`).emit('round:phase', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId: window.roundId,
        phase: 'buzz_open',
        openAt: window.openAt,
        closeAt: window.closeAt,
      });
      io.to(`room:${room.roomCode}`).emit('buzz:ranking', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId: window.roundId,
        ranking,
      });

      return ackOk(callback, { roundId: window.roundId, window, ranking, stateVersion: room.stateVersion });
    } catch (error) {
      const p = ackError(callback, error);
      socket.emit('room:error', p.error);
      return p;
    }
  });

  socket.on('gm:buzz_close', async (payload = {}, callback) => {
    try {
      requireGm();
      const { room, window, ranking } = await closeBuzzWindow.execute({
        sessionId: socket.data.sessionId,
        roundId: payload.roundId || roomRepository.getBySessionId(socket.data.sessionId)?.currentRoundId,
      });

      io.to(`room:${room.roomCode}`).emit('round:phase', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId: window.roundId,
        phase: 'buzz_locked',
        openAt: window.openAt,
        closeAt: window.closeAt,
      });
      io.to(`room:${room.roomCode}`).emit('buzz:ranking', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId: window.roundId,
        ranking,
      });
      return ackOk(callback, { roundId: window.roundId, window, ranking, stateVersion: room.stateVersion });
    } catch (error) {
      const p = ackError(callback, error);
      socket.emit('room:error', p.error);
      return p;
    }
  });

  socket.on('player:buzz_press', async (payload = {}, callback) => {
    try {
      requirePlayer();
      const roundId = payload.roundId || roomRepository.getBySessionId(socket.data.sessionId)?.currentRoundId;
      const { room, entry, ranking } = await registerBuzzPress.execute({
        sessionId: socket.data.sessionId,
        roundId,
        playerId: socket.data.playerId,
        clientPressedAt: payload.clientPressedAt || null,
      });

      const accepted = {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId,
        playerId: entry.playerId,
        rank: entry.rank,
        receivedAtServer: entry.receivedAtServer,
      };
      socket.emit('buzz:accepted', accepted);
      io.to(`room:${room.roomCode}`).emit('buzz:ranking', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId,
        ranking,
      });
      return ackOk(callback, accepted);
    } catch (error) {
      const p = ackError(callback, error);
      // send rejected specifically for player press
      socket.emit('buzz:rejected', {
        code: p.error.code,
        message: p.error.message,
        roundId: payload.roundId || null,
      });
      socket.emit('room:error', p.error);
      return p;
    }
  });
}

module.exports = { registerBuzzHandlers };
