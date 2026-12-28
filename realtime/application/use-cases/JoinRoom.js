const { RealtimeError, ErrorCodes } = require('../../domain/RealtimeErrors');
const { randomToken, hashToken, verifyTokenHash } = require('../../infrastructure/TokenService');

class JoinRoom {
  constructor({ roomRepository, sessionGateway }) {
    this.roomRepository = roomRepository;
    this.sessionGateway = sessionGateway;
  }

  async execute({ sessionId, roomCode, role, token, playerId, displayName, socketId }) {
    if (!role || !['gm', 'player', 'display'].includes(role)) {
      throw new RealtimeError(ErrorCodes.INVALID_PAYLOAD, 'Invalid role');
    }

    const lookup = sessionId || roomCode;
    let room = this.roomRepository.findByCodeOrSessionId(lookup);

    // GM can create room by sessionId (source of truth is existing session)
    let session = null;
    if (sessionId) session = await this.sessionGateway.getSession(sessionId);
    if (!session && room) session = await this.sessionGateway.getSession(room.sessionId);

    if (!session) {
      throw new RealtimeError(ErrorCodes.ROOM_NOT_FOUND, 'Session/room not found');
    }

    if (!room) {
      room = this.roomRepository.getOrCreateForSession(session.id);
    }

    if (role === 'gm') {
      // MVP: allow GM join by room/session code without token (UX simplificada).
      // Si se provee token, se valida.
      if (token && !this.sessionGateway.verifyGmToken(session.id, token)) {
        throw new RealtimeError(ErrorCodes.NOT_AUTHORIZED, 'Invalid GM token');
      }
      room.connectGm(socketId);
      room.nextStateVersion();
      return {
        room,
        session,
        role,
        issuedToken: null,
        playerId: null,
        state: this.sessionGateway.buildGmState(session, room),
      };
    }

    if (role === 'display') {
      // display token optional on first join; if provided, must match any known display OR be accepted as first-seen? Keep simple: issue on first join.
      let issuedToken = null;
      let displayTokenHash = null;
      if (token) {
        displayTokenHash = hashToken(token);
        // token is accepted (MVP). If we later persist, verify.
      } else {
        issuedToken = randomToken(18);
        displayTokenHash = hashToken(issuedToken);
      }
      room.connectDisplay({ socketId, displayTokenHash });
      room.nextStateVersion();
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
      // first join (or room memory lost). If token provided, accept and bind; else issue.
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
