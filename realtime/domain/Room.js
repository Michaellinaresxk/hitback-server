const LANGUAGES = ['es', 'en', 'pl'];

class Room {
  constructor({ sessionId, roomCode, createdAt = Date.now() }) {
    this.sessionId = sessionId;
    this.roomCode = roomCode;
    this.status = 'lobby'; // lobby | playing | finished
    this.createdAt = createdAt;
    this.stateVersion = 0;
    this.language = null; // the GM's app language; the TV follows it

    this.gm = { connected: false, socketId: null, lastSeenAt: null };
    this.displays = new Map(); // socketId -> { connected, displayTokenHash, lastSeenAt }
    this.players = new Map(); // playerId -> { playerId, name, connected, socketId, playerTokenHash, lastSeenAt }

    this.currentRoundId = null;
    this.buzzWindow = null; // { roundId, openAt, closeAt, closed }
    this.buzzRanking = []; // [{ playerId, receivedAtServer, rank, clientPressedAt }]
  }

  nextStateVersion() {
    this.stateVersion += 1;
    return this.stateVersion;
  }

  setLanguage(language) {
    if (!LANGUAGES.includes(language)) return false;
    this.language = language;
    return true;
  }

  setStatus(status) {
    this.status = status;
  }

  // --- GM ---
  connectGm(socketId) {
    this.gm.connected = true;
    this.gm.socketId = socketId;
    this.gm.lastSeenAt = Date.now();
  }
  disconnectGm(socketId) {
    if (this.gm.socketId && socketId && this.gm.socketId !== socketId) return;
    this.gm.connected = false;
    this.gm.socketId = null;
    this.gm.lastSeenAt = Date.now();
  }

  // --- Displays (read-only) ---
  connectDisplay({ socketId, displayTokenHash }) {
    this.displays.set(socketId, {
      connected: true,
      displayTokenHash,
      lastSeenAt: Date.now(),
    });
  }
  disconnectDisplay(socketId) {
    this.displays.delete(socketId);
  }

  // --- Players ---
  upsertPlayer({ playerId, name, socketId, playerTokenHash }) {
    const existing = this.players.get(playerId);
    this.players.set(playerId, {
      playerId,
      name: name || existing?.name || `Player ${playerId}`,
      connected: true,
      socketId,
      playerTokenHash: playerTokenHash || existing?.playerTokenHash || null,
      lastSeenAt: Date.now(),
    });
    return this.players.get(playerId);
  }

  disconnectSocket(socketId) {
    if (this.gm.socketId === socketId) this.disconnectGm(socketId);
    if (this.displays.has(socketId)) this.disconnectDisplay(socketId);
    for (const [playerId, p] of this.players.entries()) {
      if (p.socketId === socketId) {
        this.players.set(playerId, { ...p, connected: false, socketId: null, lastSeenAt: Date.now() });
      }
    }
  }

  getPlayer(playerId) {
    return this.players.get(playerId) || null;
  }

  releasePlayer(playerId) {
    const existing = this.players.get(playerId);
    if (!existing) return false;
    this.players.set(playerId, {
      ...existing,
      playerTokenHash: null,
      connected: false,
      socketId: null,
      lastSeenAt: Date.now(),
    });
    this.nextStateVersion();
    return true;
  }

  presence() {
    return {
      gm: { connected: this.gm.connected },
      displays: { connectedCount: Array.from(this.displays.values()).filter((d) => d.connected).length },
      players: Array.from(this.players.values()).map((p) => ({
        playerId: p.playerId,
        name: p.name,
        connected: p.connected,
      })),
    };
  }

  // --- Buzz (S4) ---
  openBuzzWindow({ roundId, windowMs = 15000, now = Date.now() }) {
    this.currentRoundId = roundId;
    this.buzzWindow = {
      roundId,
      openAt: now,
      closeAt: now + Number(windowMs),
      closed: false,
    };
    this.buzzRanking = [];
    this.status = 'playing';
    this.nextStateVersion();
    return this.buzzWindow;
  }

  closeBuzzWindow({ roundId, now = Date.now() }) {
    if (!this.buzzWindow) return null;
    if (roundId && this.buzzWindow.roundId !== roundId) return this.buzzWindow;
    if (this.buzzWindow.closed) return this.buzzWindow;
    this.buzzWindow = { ...this.buzzWindow, closed: true, closeAt: Math.min(this.buzzWindow.closeAt, now) };
    this.nextStateVersion();
    return this.buzzWindow;
  }

  isBuzzOpen(roundId, now = Date.now()) {
    const w = this.buzzWindow;
    if (!w) return false;
    if (roundId && w.roundId !== roundId) return false;
    if (w.closed) return false;
    return now >= w.openAt && now <= w.closeAt;
  }

  hasBuzzed(playerId, roundId) {
    return this.buzzRanking.some((e) => e.playerId === playerId && e.roundId === roundId);
  }

  registerBuzz({ playerId, roundId, clientPressedAt = null, now = Date.now() }) {
    const entry = {
      playerId,
      roundId,
      receivedAtServer: now,
      clientPressedAt,
      rank: this.buzzRanking.length + 1,
    };
    this.buzzRanking.push(entry);
    this.nextStateVersion();
    return entry;
  }

  getBuzzRanking(roundId) {
    return this.buzzRanking
      .filter((e) => !roundId || e.roundId === roundId)
      .map((e) => ({ ...e }));
  }
}

module.exports = Room;
