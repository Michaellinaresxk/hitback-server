const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');
const { randomToken, hashToken, verifyTokenHash } = require('../../infrastructure/TokenService');

class JoinRoom {
  constructor({ roomRepository, sessionGateway }) {
    this.roomRepository = roomRepository;
    this.sessionGateway = sessionGateway;
  }

  async execute({ sessionId, roomCode, role, token, playerId, displayName, language, socketId }) {
    if (!role || !['gm', 'player', 'display'].includes(role)) {
      throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'Invalid role');
    }

    // Prefer roomCode lookup when provided (web lobby flow), fallback to sessionId
    let room = null;
    if (roomCode) room = this.roomRepository.findByCodeOrSessionId(roomCode);
    if (!room && sessionId) room = this.roomRepository.findByCodeOrSessionId(sessionId);

    // GM can create room by sessionId (source of truth is existing session)
    let session = null;
    // The TV and the phones reconnect with the last game they saw: the room knows the current one.
    const followsRoom = role !== 'gm' && room?.sessionId;
    if (sessionId && !followsRoom) session = await this.sessionGateway.getSession(sessionId);
    if (!session && room?.sessionId) session = await this.sessionGateway.getSession(room.sessionId);

    // If GM joins by roomCode and provides sessionId, bind that session to the room.
    if (role === 'gm' && room && sessionId && session && room.sessionId !== session.id) {
      room = this.roomRepository.bindSession(room.roomCode, session.id) || room;
    }

    if (!room && session) {
      room = this.roomRepository.getOrCreateForSession(session.id);
    }

    // Allow lobby room (no session yet) for display/player/gm waiting
    if (!room) {
      throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session/room not found');
    }

    if (role === 'gm') {
      // MVP: code-only UX. If token provided, validate it when session exists.
      if (token && session && !this.sessionGateway.verifyGmToken(session.id, token)) {
        throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Invalid GM token');
      }
      if (sessionId && !session) {
        throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session not found');
      }
      room.connectGm(socketId);
      room.setLanguage(language);
      room.nextStateVersion();
      this.roomRepository.persist(room);
      return {
        room,
        session,
        role,
        issuedToken: null,
        playerId: null,
        state: session ? this.sessionGateway.buildGmState(session, room) : { roomCode: room.roomCode, sessionId: room.sessionId, status: 'lobby' },
      };
    }

    if (!session) {
      // room exists (lobby) but no session bound yet
      if (role === 'display') {
        const issuedToken = token || randomToken(18);
        room.connectDisplay({ socketId, displayTokenHash: hashToken(issuedToken) });
        room.nextStateVersion();
        this.roomRepository.persist(room);
        return { room, session: null, role, issuedToken: token ? null : issuedToken, playerId: null, state: { roomCode: room.roomCode, sessionId: null, status: 'lobby', players: [] } };
      }
      throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session not bound yet. GM must connect first.');
    }

    if (role === 'display') {
      let issuedToken = null;
      let displayTokenHash = null;
      if (token) {
        displayTokenHash = hashToken(token);
      } else {
        issuedToken = randomToken(18);
        displayTokenHash = hashToken(issuedToken);
      }
      room.connectDisplay({ socketId, displayTokenHash });
      room.nextStateVersion();
      this.roomRepository.persist(room);
      return {
        room,
        session,
        role,
        issuedToken,
        playerId: null,
        state: this.sessionGateway.buildPublicState(session, room),
      };
    }

    // player
    if (!playerId) {
      throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'playerId is required for player role');
    }
    const sessionPlayer = (session.players || []).find((p) => p.id === playerId);
    if (!sessionPlayer) {
      throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Player does not belong to session');
    }

    const existing = room.getPlayer(playerId);
    let issuedToken = null;
    let playerTokenHash = existing?.playerTokenHash || null;

    if (existing?.playerTokenHash) {
      if (!token || !verifyTokenHash(token, existing.playerTokenHash)) {
        throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Invalid player token');
      }
    } else {
      if (token) {
        playerTokenHash = hashToken(token);
      } else {
        issuedToken = randomToken(18);
        playerTokenHash = hashToken(issuedToken);
      }
    }

    room.upsertPlayer({
      playerId,
      name: displayName || sessionPlayer.name,
      socketId,
      playerTokenHash,
    });
    room.nextStateVersion();
    this.roomRepository.persist(room);

    return {
      room,
      session,
      role,
      issuedToken,
      playerId,
      state: this.sessionGateway.buildPlayerState(session, room, playerId),
    };
  }
}

module.exports = JoinRoom;
