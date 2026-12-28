const { Server } = require('socket.io');
const MemoryRoomRepository = require('./infrastructure/MemoryRoomRepository');
const SessionGateway = require('./infrastructure/SessionGateway');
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
const { gameService } = require('../routes/gameSession');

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

  const roomRepository = new MemoryRoomRepository();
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
