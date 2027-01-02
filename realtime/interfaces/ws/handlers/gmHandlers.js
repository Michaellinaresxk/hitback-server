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
    // The room can move on to another game while this socket stays connected.
    const room = roomRepository.findByCodeOrSessionId(socket.data?.roomCode || socket.data?.sessionId);
    return room?.sessionId || socket.data?.sessionId || null;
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

  // Same room, same players and same music, from zero. The phones and the TV follow the room.
  socket.on('gm:play_again', async (payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const previousId = resolveSessionId();
      const room = previousId ? roomRepository.getBySessionId(previousId) : null;
      if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');
      // The answer carries the new game's token: only who owns the finished one gets it.
      if (!sessionGateway.verifyGmToken(previousId, payload.token)) throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Invalid GM token');

      const result = await persistMutation(previousId, async () => {
        if (room.sessionId !== previousId) return { success: false, error: 'La partida nueva ya empezó' };
        const created = gameService.createRematch(previousId, payload.worldTourRoutes);
        if (!created.success) return created;
        try {
          const started = gameService.startGame(created.session.id);
          if (!started.success) throw new Error(started.error);
          await gameService.persistSession(created.session.id);
        } catch (error) {
          gameService.deleteSession(created.session.id);
          throw error;
        }
        roomRepository.bindSession(room.roomCode, created.session.id);
        return created;
      });
      if (!result.success) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, result.error);
      await broadcastState(result.session.id);
      return ackOk(callback, { sessionId: result.session.id, capabilityToken: result.capabilityToken });
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  // The GM leaves after the final: the TV gets ready for whoever comes next.
  socket.on('gm:close_room', (_payload, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      io.to(`room:${socket.data.roomCode}`).emit('room:closed', { roomCode: socket.data.roomCode });
      return ackOk(callback);
    } catch (error) { const p = ackError(callback, error); socket.emit('room:error', p.error); }
  });

  socket.on('gm:set_language', async (payload = {}, callback) => {
    try {
      if (socket.data?.role !== 'gm') throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'GM role required');
      const room = roomRepository.getByRoomCode(socket.data.roomCode);
      if (!room) throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Room not found');
      if (!room.setLanguage(payload.language)) throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'Unsupported language');
      if (room.sessionId) await broadcastState(room.sessionId);
      return ackOk(callback);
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

      const { room, result, answerResult, publicState, gmState } = await resolveRound.execute({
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

      io.to(`room:${room.roomCode}`).emit('round:answer_result', answerResult);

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
