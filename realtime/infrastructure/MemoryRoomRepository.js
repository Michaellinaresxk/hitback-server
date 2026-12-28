const Room = require('../domain/Room');

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

class MemoryRoomRepository {
  constructor() {
    this.bySessionId = new Map();
    this.byRoomCode = new Map();
  }

  getBySessionId(sessionId) {
    return this.bySessionId.get(sessionId) || null;
  }

  getByRoomCode(roomCode) {
    return this.byRoomCode.get(String(roomCode || '').toUpperCase()) || null;
  }

  findByCodeOrSessionId(codeOrSessionId) {
    if (!codeOrSessionId) return null;
    return this.getBySessionId(codeOrSessionId) || this.getByRoomCode(codeOrSessionId);
  }

  createForSession(sessionId) {
    const existing = this.bySessionId.get(sessionId);
    if (existing) return existing;

    let roomCode = makeRoomCode();
    while (this.byRoomCode.has(roomCode)) roomCode = makeRoomCode();

    const room = new Room({ sessionId, roomCode });
    this.bySessionId.set(sessionId, room);
    this.byRoomCode.set(roomCode, room);
    return room;
  }

  createRoomCode() {
    let roomCode = makeRoomCode();
    while (this.byRoomCode.has(roomCode)) roomCode = makeRoomCode();
    const room = new Room({ sessionId: null, roomCode });
    this.byRoomCode.set(roomCode, room);
    return room;
  }

  bindSession(roomCode, sessionId) {
    const room = this.getByRoomCode(roomCode);
    if (!room) return null;
    room.sessionId = sessionId;
    this.bySessionId.set(sessionId, room);
    return room;
  }

  getOrCreateForSession(sessionId) {
    return this.getBySessionId(sessionId) || this.createForSession(sessionId);
  }

  list() {
    return Array.from(this.byRoomCode.values()).map((r) => ({
      sessionId: r.sessionId,
      roomCode: r.roomCode,
      status: r.status,
      stateVersion: r.stateVersion,
      gmConnected: r.gm.connected,
      players: r.presence().players.length,
      displays: r.presence().displays.connectedCount,
    }));
  }
}

module.exports = MemoryRoomRepository;
