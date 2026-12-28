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

function registerRoomHandlers({ io, socket, joinRoom, rejoinRoom, syncRoomState, roomRepository }) {
  const emitPresence = (room) => {
    io.to(room.sessionId).emit('room:presence', {
      sessionId: room.sessionId,
      roomCode: room.roomCode,
      stateVersion: room.stateVersion,
      presence: room.presence(),
    });
  };

  const emitRoomState = (room, sessionGateway, session) => {
    // Per-socket tailored state; easiest is to emit public state to room and gm/player-specific states individually.
    // For MVP we emit a public state to everyone; GM can also request sync for gm state.
    const publicState = sessionGateway.buildPublicState(session, room);
    io.to(room.sessionId).emit('room:state', {
      sessionId: room.sessionId,
      roomCode: room.roomCode,
      stateVersion: room.stateVersion,
      publicState,
    });
  };

  async function handleJoin(payload = {}, callback) {
    try {
      const result = await joinRoom.execute({
        sessionId: payload.sessionId,
        roomCode: payload.roomCode,
        role: payload.role,
        token: payload.token,
        playerId: payload.playerId,
        displayName: payload.displayName,
        socketId: socket.id,
      });

      const { room, session, role, issuedToken, playerId, state } = result;

      socket.data.sessionId = room.sessionId;
      socket.data.roomCode = room.roomCode;
      socket.data.role = role;
      socket.data.playerId = playerId || null;

      socket.join(room.sessionId);

      // Send tailored state to this socket
      socket.emit('room:state', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        state,
        role,
      });

      // Also broadcast public presence/state to room
      emitPresence(room);
      emitRoomState(room, joinRoom.sessionGateway, session);

      return ackOk(callback, {
        roomCode: room.roomCode,
        sessionId: room.sessionId,
        role,
        playerId,
        issuedToken,
        stateVersion: room.stateVersion,
        state,
      });
    } catch (error) {
      const payload = ackError(callback, error);
      socket.emit('room:error', payload.error);
      return payload;
    }
  }

  async function handleRejoin(payload = {}, callback) {
    try {
      const result = await rejoinRoom.execute({
        sessionId: payload.sessionId,
        roomCode: payload.roomCode,
        role: payload.role,
        token: payload.token,
        playerId: payload.playerId,
        displayName: payload.displayName,
        socketId: socket.id,
      });
      const { room, session, role, issuedToken, playerId, state } = result;

      socket.data.sessionId = room.sessionId;
      socket.data.roomCode = room.roomCode;
      socket.data.role = role;
      socket.data.playerId = playerId || null;
      socket.join(room.sessionId);

      socket.emit('room:state', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        state,
        role,
        rejoined: true,
      });
      emitPresence(room);
      emitRoomState(room, joinRoom.sessionGateway, session);

      return ackOk(callback, {
        roomCode: room.roomCode,
        sessionId: room.sessionId,
        role,
        playerId,
        issuedToken,
        stateVersion: room.stateVersion,
        state,
        rejoined: true,
      });
    } catch (error) {
      const payload = ackError(callback, error);
      socket.emit('room:error', payload.error);
      return payload;
    }
  }

  async function handleSync(payload = {}, callback) {
    try {
      const sessionId = payload.sessionId || socket.data.sessionId;
      const role = payload.role || socket.data.role;
      const playerId = payload.playerId || socket.data.playerId;
      const roomCode = payload.roomCode || socket.data.roomCode;
      const result = await syncRoomState.execute({ sessionId, roomCode, role, playerId });
      const { room, state } = result;
      socket.emit('room:state', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        state,
        role,
        synced: true,
      });
      return ackOk(callback, { roomCode: room.roomCode, sessionId: room.sessionId, stateVersion: room.stateVersion, state });
    } catch (error) {
      const payload = ackError(callback, error);
      socket.emit('room:error', payload.error);
      return payload;
    }
  }

  function handleDisconnect() {
    const { sessionId } = socket.data || {};
    if (!sessionId) return;
    const room = roomRepository.getBySessionId(sessionId);
    if (!room) return;
    room.disconnectSocket(socket.id);
    room.nextStateVersion();
    emitPresence(room);
  }

  socket.on('room:join', handleJoin);
  socket.on('room:rejoin', handleRejoin);
  socket.on('room:sync', handleSync);
  socket.on('disconnect', handleDisconnect);
}

module.exports = { registerRoomHandlers };
