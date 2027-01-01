const { RealtimeError, ErrorCodes } = require('../../../domain/RealtimeErrors');
const { persistMutation, gameService } = require('../../../../routes/gameSession');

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

/**
 * City decisions and backstage cards belong to the player who landed there.
 * A player may only act as themself; GM/display act on the pending player.
 */
function actingPlayerId(socket, requestedPlayerId) {
  const { role, playerId } = socket.data || {};
  if (role === 'player' && playerId) return playerId;
  if (role === 'gm' || role === 'display') return requestedPlayerId;
  throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Player, GM or display role required');
}

function registerGmHandlers({ io, socket, resolveRound, sessionGateway, roomRepository }) {
  async function broadcastState(sessionId) {
    const room = roomRepository.getBySessionId(sessionId);
    if (!room) return;
    const session = await sessionGateway.getSession(sessionId);
    if (!session) return;
    room.nextStateVersion();
    const publicState = sessionGateway.buildPublicState(session, room);
    io.to(`room:${room.roomCode}`).emit('room:state', { sessionId: room.sessionId, roomCode: room.roomCode, stateVersion: room.stateVersion, publicState });
  }

  function resolveSessionId() {
    if (socket.data?.sessionId) return socket.data.sessionId;
    const room = roomRepository.findByCodeOrSessionId(socket.data?.roomCode || socket.data?.sessionId);
    if (room?.sessionId) { socket.data.sessionId = room.sessionId; return room.sessionId; }
    return null;
  }

  socket.on('gm:start_game', async (_payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const sessionId = resolveSessionId();
      if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'No session bound');
      const result = await persistMutation(sessionId, () => gameService.startGame(sessionId));
      if (!result?.success) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, result?.error || 'No se pudo iniciar');
      await broadcastState(sessionId);
      return ackOk(callback, { result });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:next_round', async (payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const sessionId = resolveSessionId();
      if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'No session bound');
      const result = await persistMutation(sessionId, () => gameService.nextRound(sessionId, payload.forceQuestionType));
      if (!result?.success) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, result?.error || 'No se pudo crear ronda');
      await broadcastState(sessionId);
      const room = roomRepository.getBySessionId(sessionId);
      const session = await sessionGateway.getSession(sessionId);
      const roundStatus = session?.currentRound?.status;
      if (room && roundStatus !== 'betting') {
        io.to(`room:${room.roomCode}`).emit('round:audio_play', { roomCode: room.roomCode, roundNumber: result?.round?.number });
      }
      return ackOk(callback, { result });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:start_round', async (_payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const sessionId = resolveSessionId();
      if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'No session bound');
      const result = await persistMutation(sessionId, () => gameService.startRound(sessionId));
      if (!result?.success) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, result?.error || 'No se pudo iniciar la ronda');
      await broadcastState(sessionId);
      const room = roomRepository.getBySessionId(sessionId);
      if (room) io.to(`room:${room.roomCode}`).emit('round:audio_play', { roomCode: room.roomCode, roundNumber: result?.round?.number });
      return ackOk(callback, { result });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:play_audio', async (_payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const sessionId = resolveSessionId();
      const room = sessionId ? roomRepository.getBySessionId(sessionId) : roomRepository.findByCodeOrSessionId(socket.data?.roomCode);
      if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');
      const session = sessionId ? await sessionGateway.getSession(sessionId) : null;
      if (session?.currentRound?.status === 'betting') {
        throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'No se puede reproducir audio en sala de espera');
      }
      io.to(`room:${room.roomCode}`).emit('round:audio_play', { roomCode: room.roomCode });
      return ackOk(callback, { ok: true });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:release_player', async (payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const sessionId = resolveSessionId();
      const room = sessionId ? roomRepository.getBySessionId(sessionId) : roomRepository.findByCodeOrSessionId(socket.data?.roomCode);
      if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');
      const playerId = payload.playerId;
      if (!playerId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'playerId required');
      room.releasePlayer(playerId);
      if (roomRepository.persist) roomRepository.persist(room);
      await broadcastState(sessionId);
      io.to(`room:${room.roomCode}`).emit('room:presence', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        presence: room.presence(),
      });
      return ackOk(callback, { ok: true, playerId });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:tour_show_venue', async (_payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const sessionId = resolveSessionId();
      const room = sessionId ? roomRepository.getBySessionId(sessionId) : roomRepository.findByCodeOrSessionId(socket.data?.roomCode);
      if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');
      io.to(`room:${room.roomCode}`).emit('tour:show_venue', { roomCode: room.roomCode });
      return ackOk(callback, { ok: true });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:city_decision', async (payload = {}, callback) => {
    try {
      const sessionId = resolveSessionId();
      if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'No session bound');
      const command = {
        playerId: actingPlayerId(socket, payload.playerId),
        position: Number(payload.position),
        choice: payload.choice,
        idempotencyKey: payload.idempotencyKey,
      };
      const result = await persistMutation(sessionId, () => gameService.resolveCityDecision(sessionId, command, { idempotencyKey: command.idempotencyKey }));
      if (!result?.success) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, result?.error || 'No se pudo resolver la decisión');
      await broadcastState(sessionId);
      return ackOk(callback, { result });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:backstage_discard', async (payload = {}, callback) => {
    try {
      const sessionId = resolveSessionId();
      if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'No session bound');
      const playerId = actingPlayerId(socket, payload.playerId || null);
      const result = await persistMutation(sessionId, () => gameService.discardBackstageCard(sessionId, playerId));
      if (!result?.success) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, result?.error || 'No se pudo descartar');
      await broadcastState(sessionId);
      return ackOk(callback, { result });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:reaction_use', async (payload = {}, callback) => {
    try {
      const sessionId = resolveSessionId();
      if (!sessionId) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'No session bound');
      const command = {
        sourcePlayerId: actingPlayerId(socket, payload.sourcePlayerId),
        cardType: payload.cardType,
        targetPlayerId: payload.targetPlayerId || null,
        payload: payload.payload || {},
        idempotencyKey: payload.idempotencyKey,
      };
      const result = await persistMutation(sessionId, () => gameService.applyReactionCard(sessionId, command, { idempotencyKey: command.idempotencyKey }));
      if (!result?.success) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, result?.error || 'No se pudo usar la carta');
      await broadcastState(sessionId);
      return ackOk(callback, { result });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:resolve', async (payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const sessionId = resolveSessionId();
      if (!sessionId) throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Join room first');

      const { room, result, publicState, gmState } = await resolveRound.execute({
        sessionId,
        roundId: payload.roundId || null,
        winnerId: payload.winnerId ?? null,
        scoreModifiers: payload.scoreModifiers || {},
        usePowerCard: payload.usePowerCard || null,
        idempotencyKey: payload.idempotencyKey || null,
      });

      io.to(`room:${room.roomCode}`).emit('game:resolved', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        roundId: payload.roundId || room.currentRoundId || null,
        result,
        publicState,
      });

      io.to(`room:${room.roomCode}`).emit('room:state', {
        sessionId: room.sessionId,
        roomCode: room.roomCode,
        stateVersion: room.stateVersion,
        publicState,
      });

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
