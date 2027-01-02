const Room = require('../domain/Room');

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

class MemoryRoomRepository {
  constructor({ persistence } = {}) {
    this.bySessionId = new Map();
    this.byRoomCode = new Map();
    this.persistence = persistence || null;
  }

  async hydrate() {
    if (!this.persistence) return;
    try {
      await this.persistence.initialize();
      const rows = await this.persistence.loadAll();
      for (const row of rows) {
        if (!row?.roomCode) continue;
        const room = new Room({ sessionId: row.sessionId || row.data?.sessionId || null, roomCode: row.roomCode });
        room.status = row.data?.status || room.status;
        room.stateVersion = Number(row.data?.stateVersion || 0);
        const players = row.data?.players || {};
        for (const [playerId, p] of Object.entries(players)) {
          if (!playerId) continue;
          room.players.set(playerId, {
            playerId,
            name: p.name || `Player ${playerId}`,
            connected: false,
            socketId: null,
            playerTokenHash: p.playerTokenHash || null,
            lastSeenAt: null,
          });
        }
        this.byRoomCode.set(room.roomCode, room);
        if (room.sessionId) this.bySessionId.set(room.sessionId, room);
      }
      console.log(`[realtime] hydrated ${rows.length} room(s) from persistence`);
    } catch (error) {
      console.warn('[realtime] room persistence unavailable, using memory only:', error.message);
    }
  }

  persist(room) {
    if (!this.persistence || !room) return;
    this.persistence.save(room).catch((error) => {
      console.warn('[realtime] failed to persist room', room.roomCode, error.message);
    });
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
    this.persist(room);
    return room;
  }

  createRoomCode() {
    let roomCode = makeRoomCode();
    while (this.byRoomCode.has(roomCode)) roomCode = makeRoomCode();
    const room = new Room({ sessionId: null, roomCode });
    this.byRoomCode.set(roomCode, room);
    this.persist(room);
    return room;
  }

  bindSession(roomCode, sessionId) {
    const room = this.getByRoomCode(roomCode);
    if (!room) return null;
    // The previous game must not reach this room any more.
    if (this.bySessionId.get(room.sessionId) === room) this.bySessionId.delete(room.sessionId);
    room.sessionId = sessionId;
    this.bySessionId.set(sessionId, room);
    this.persist(room);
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
