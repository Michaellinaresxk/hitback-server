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
    this.sessionIdByRoomCode = new Map();
  }

  getBySessionId(sessionId) {
    return this.bySessionId.get(sessionId) || null;
  }

  getByRoomCode(roomCode) {
    const sessionId = this.sessionIdByRoomCode.get(String(roomCode || '').toUpperCase());
    if (!sessionId) return null;
    return this.bySessionId.get(sessionId) || null;
  }

  findByCodeOrSessionId(codeOrSessionId) {
    if (!codeOrSessionId) return null;
    return this.getBySessionId(codeOrSessionId) || this.getByRoomCode(codeOrSessionId);
  }

  createForSession(sessionId) {
    const existing = this.bySessionId.get(sessionId);
    if (existing) return existing;

    let roomCode = makeRoomCode();
    while (this.sessionIdByRoomCode.has(roomCode)) roomCode = makeRoomCode();

    const room = new Room({ sessionId, roomCode });
    this.bySessionId.set(sessionId, room);
    this.sessionIdByRoomCode.set(roomCode, sessionId);
    return room;
  }

  getOrCreateForSession(sessionId) {
    return this.getBySessionId(sessionId) || this.createForSession(sessionId);
  }

  list() {
    return Array.from(this.bySessionId.values()).map((r) => ({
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
