const { RealtimeError, ErrorCodes } = require('../../../domain/RealtimeErrors');

function ackError(callback, error) {
  const payload = {
    success: false,
    error: { code: error.code || ErrorCodes.UNKNOWN_EVENT, message: error.message || 'Unexpected error', details: error.details },
  };
  if (typeof callback === 'function') callback(payload);
  return payload;
}
function ackOk(callback, payload = {}) {
  const res = { success: true, ...payload };
  if (typeof callback === 'function') callback(res);
  return res;
}

function registerGmHandlers({ io, socket, resolveRound, sessionGateway }) {
  socket.on('gm:resolve', async (payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      if (!socket.data?.sessionId) throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Join room first');

      const { room, result, publicState, gmState } = await resolveRound.execute({
        sessionId: socket.data.sessionId,
        roundId: payload.roundId || null,
        winnerId: payload.winnerId ?? null,
        scoreModifiers: payload.scoreModifiers || {},
        usePowerCard: payload.usePowerCard || null,
        idempotencyKey: payload.idempotencyKey || null,
      });

      // Broadcast canonical result
      io.to(room.sessionId).emit('game:resolved', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId: payload.roundId || room.currentRoundId || null,
        result,
        publicState,
      });

      // Broadcast public state
      io.to(room.sessionId).emit('room:state', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        publicState,
      });

      // Send GM detailed state to GM socket
      socket.emit('room:state', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        state: gmState,
        role: 'gm',
      });

      return ackOk(callback, { stateVersion: room.stateVersion, result, publicState });
    } catch (error) {
      const p = ackError(callback, error);
      socket.emit('room:error', p.error);
      return p;
    }
  });
}

module.exports = { registerGmHandlers };
