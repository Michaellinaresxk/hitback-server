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
  const roomChannel = (room) => `room:${room.roomCode}`;
  const emitPresence = (room) => {
    io.to(roomChannel(room)).emit('room:presence', {
      sessionId: room.sessionId,
      roomCode: room.roomCode,
      stateVersion: room.stateVersion,
      presence: room.presence(),
    });
  };

  const emitRoomState = (room, sessionGateway, session) => {
    const publicState = session ? sessionGateway.buildPublicState(session, room) : { roomCode: room.roomCode, sessionId: room.sessionId, status: 'lobby', players: [] };
    io.to(roomChannel(room)).emit('room:state', {
      sessionId: room.sessionId,
      roomCode: room.roomCode,
      stateVersion: room.stateVersion,
      publicState,
    });
  };

  async function handleJoin(payload = {}, callback) {
    try {
      console.log('[realtime] join request', { role: payload.role, roomCode: payload.roomCode, sessionId: payload.sessionId, playerId: payload.playerId });
      const result = await joinRoom.execute({
        sessionId: payload.sessionId,
        roomCode: payload.roomCode,
        role: payload.role,
        token: payload.token,
        playerId: payload.playerId,
        displayName: payload.displayName,
        language: payload.language,
        socketId: socket.id,
      });

      const { room, session, role, issuedToken, playerId, state } = result;
      console.log('[realtime] join ok', { role, roomCode: room.roomCode, sessionId: room.sessionId, playerId });

      socket.data.sessionId = room.sessionId;
      socket.data.roomCode = room.roomCode;
      socket.data.role = role;
      socket.data.playerId = playerId || null;

      socket.join(room.sessionId);
      socket.join(`room:${room.roomCode}`);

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
        language: payload.language,
        socketId: socket.id,
      });
      const { room, session, role, issuedToken, playerId, state } = result;

      socket.data.sessionId = room.sessionId;
      socket.data.roomCode = room.roomCode;
      socket.data.role = role;
      socket.data.playerId = playerId || null;
      socket.join(room.sessionId);
      socket.join(roomChannel(room));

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
    const { roomCode } = socket.data || {};
    if (!roomCode) return;
    const room = roomRepository.getByRoomCode(roomCode);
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
