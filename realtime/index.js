const { Server } = require('socket.io');
const MemoryRoomRepository = require('./infrastructure/MemoryRoomRepository');
const SessionGateway = require('./infrastructure/SessionGateway');
const RoomPersistence = require('./infrastructure/RoomPersistence');
const JoinRoom = require('./application/use-cases/JoinRoom');
const RejoinRoom = require('./application/use-cases/RejoinRoom');
const SyncRoomState = require('./application/use-cases/SyncRoomState');
const OpenBuzzWindow = require('./application/use-cases/OpenBuzzWindow');
const RegisterBuzzPress = require('./application/use-cases/RegisterBuzzPress');
const CloseBuzzWindow = require('./application/use-cases/CloseBuzzWindow');
const ResolveRound = require('./application/use-cases/ResolveRound');
const { registerRoomHandlers } = require('./interfaces/ws/handlers/roomHandlers');
const { registerBuzzHandlers } = require('./interfaces/ws/handlers/buzzHandlers');
const { registerGmHandlers } = require('./interfaces/ws/handlers/gmHandlers');

// Reuse the same service instance used by REST routes (single source of truth).
const { gameService, persistMutation } = require('../routes/gameSession');

function createRealtimeServer({ httpServer, corsOrigin }) {
  const io = new Server(httpServer, {
    cors: {
      origin: corsOrigin,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 30000,
    pingInterval: 25000,
  });

  const roomRepository = new MemoryRoomRepository({ persistence: new RoomPersistence() });
  roomRepository.hydrate().catch((err) => console.warn('[realtime] hydrate failed:', err.message));
  const sessionGateway = new SessionGateway(gameService);

  const joinRoom = new JoinRoom({ roomRepository, sessionGateway });
  const rejoinRoom = new RejoinRoom({ joinRoom });
  const syncRoomState = new SyncRoomState({ roomRepository, sessionGateway });
  const openBuzzWindow = new OpenBuzzWindow({ roomRepository, sessionGateway });
  const registerBuzzPress = new RegisterBuzzPress({ roomRepository, sessionGateway });
  const closeBuzzWindow = new CloseBuzzWindow({ roomRepository, sessionGateway });
  const resolveRound = new ResolveRound({ roomRepository, sessionGateway });

  io.on('connection', (socket) => {
    console.log(`[realtime] connected ${socket.id}`);

    socket.emit('connection_established', {
      socketId: socket.id,
      timestamp: Date.now(),
    });

    registerRoomHandlers({
      io,
      socket,
      joinRoom,
      rejoinRoom,
      syncRoomState,
      roomRepository,
      sessionGateway,
    });

    registerBuzzHandlers({
      io,
      socket,
      roomRepository,
      sessionGateway,
      openBuzzWindow,
      registerBuzzPress,
      closeBuzzWindow,
    });

    registerGmHandlers({
      io,
      socket,
      resolveRound,
      sessionGateway,
      roomRepository,
    });

    socket.on('player:answer', async (payload = {}, callback) => {
      try {
        const roomCode = payload.roomCode || socket.data.roomCode;
        const room = roomCode ? roomRepository.getByRoomCode(roomCode) : (socket.data.sessionId ? roomRepository.getBySessionId(socket.data.sessionId) : null);
        console.log('[realtime] player:answer recv', { roomCode, role: socket.data.role, sessionId: room?.sessionId, payloadPlayerId: payload.playerId, optionId: payload.optionId });
        if (!room) return callback?.({ success:false, error:{ code:'ROOM_NOT_FOUND', message:'Room not found' } });
        const playerId = socket.data.playerId || payload.playerId;
        if (!playerId) return callback?.({ success:false, error:{ code:'INVALID_PAYLOAD', message:'Missing playerId' } });
        // Allow player role, or GM acting as controller for a player (MVP)
        if (socket.data.role !== 'player' && socket.data.role !== 'gm') {
          return callback?.({ success:false, error:{ code:'FORBIDDEN_ROLE', message:'Only player/gm can answer' } });
        }

        const sessionId = room.sessionId || payload.sessionId;
        if (!sessionId) return callback?.({ success:false, error:{ code:'INVALID_PAYLOAD', message:'No session bound' } });

        const result = await persistMutation(sessionId, () => gameService.submitPlayerAnswer(sessionId, playerId, { optionId: payload.optionId, text: payload.text }));
        console.log('[realtime] player:answer result', { success: result.success, correct: result.correct, error: result.error });
        if (!result.success) return callback?.({ success:false, error:{ code:'ANSWER_REJECTED', message: result.error || 'Answer rejected' } });

        // Persist/emit state
        const session = await sessionGateway.getSession(sessionId);
        if (session) {
          room.nextStateVersion();
          const publicState = sessionGateway.buildPublicState(session, room);
          io.to(`room:${room.roomCode}`).emit('room:state', {
            sessionId: room.sessionId,
            roomCode: room.roomCode,
            stateVersion: room.stateVersion,
            publicState,
          });
        }

        const resultPlayer = (session?.players || []).find((p) => p.id === playerId);
        io.to(`room:${room.roomCode}`).emit('round:answer_result', {
          sessionId: room.sessionId,
          roomCode: room.roomCode,
          roundNumber: session?.round,
          playerId,
          playerName: resultPlayer?.name || null,
          // Until the round resolves, nobody else may learn what was picked or if it was right.
          ...(result.roundResolved ? { optionId: payload.optionId, correct: result.correct } : {}),
          roundResolved: result.roundResolved,
          winnerId: result.winnerId || null,
          pointsAwarded: result.pointsAwarded || 0,
          gameOver: result.gameOver || false,
          answers: result.roundResolved ? result.answers || [] : [],
        });

        return callback?.({ success:true, ...result, answers: result.roundResolved ? result.answers : [], session: undefined });
      } catch (err) {
        console.error('[realtime] player:answer error', err);
        return callback?.({ success:false, error:{ code:'INTERNAL_ERROR', message: err.message } });
      }
    });

    socket.on('player:bet', async (payload = {}, callback) => {
      try {
        const roomCode = payload.roomCode || socket.data.roomCode;
        const room = roomCode ? roomRepository.getByRoomCode(roomCode) : (socket.data.sessionId ? roomRepository.getBySessionId(socket.data.sessionId) : null);
        if (!room) return callback?.({ success:false, error:{ code:'ROOM_NOT_FOUND', message:'Room not found' } });
        if (socket.data.role !== 'player') {
          return callback?.({ success:false, error:{ code:'FORBIDDEN_ROLE', message:'Only player can bet' } });
        }
        const playerId = socket.data.playerId;
        if (!playerId) return callback?.({ success:false, error:{ code:'INVALID_PAYLOAD', message:'Missing playerId' } });

        const sessionId = room.sessionId || payload.sessionId;
        if (!sessionId) return callback?.({ success:false, error:{ code:'INVALID_PAYLOAD', message:'No session bound' } });

        const tokenValue = payload.tokenValue ?? payload.tokens;
        const result = await persistMutation(sessionId, () => gameService.placeBet(sessionId, playerId, tokenValue));
        if (!result?.success) return callback?.({ success:false, error:{ code:'BET_REJECTED', message: result?.error || 'Bet rejected', details: result } });

        const session = await sessionGateway.getSession(sessionId);
        if (session) {
          room.nextStateVersion();
          const publicState = sessionGateway.buildPublicState(session, room);
          io.to(`room:${room.roomCode}`).emit('room:state', {
            sessionId: room.sessionId,
            roomCode: room.roomCode,
            stateVersion: room.stateVersion,
            publicState,
          });
        }

        return callback?.({ success:true, ...result });
      } catch (err) {
        console.error('[realtime] player:bet error', err);
        return callback?.({ success:false, error:{ code:'INTERNAL_ERROR', message: err.message } });
      }
    });

    socket.on('disconnect', (reason) => {
      console.log(`[realtime] disconnected ${socket.id} reason=${reason}`);
    });
  });

  return {
    io,
    roomRepository,
    sessionGateway,
    useCases: { joinRoom, rejoinRoom, syncRoomState, openBuzzWindow, registerBuzzPress, closeBuzzWindow, resolveRound },
  };
}

module.exports = { createRealtimeServer };
