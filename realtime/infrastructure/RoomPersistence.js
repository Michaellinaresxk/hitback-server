const { Pool } = require('pg');

class RoomPersistence {
  constructor({ pool } = {}) {
    this.pool =
      pool ||
      new Pool({
        host: process.env.DB_HOST || 'localhost',
        port: process.env.DB_PORT || 5432,
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME || 'Hitback',
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 2000,
      });
  }

  async initialize() {
    await this.pool.query('SELECT 1 FROM realtime_rooms LIMIT 1');
  }

  async loadAll() {
    const { rows } = await this.pool.query(
      `SELECT room_code, session_id, room_data FROM realtime_rooms ORDER BY updated_at DESC LIMIT 500`,
    );
    return rows.map((r) => ({
      roomCode: r.room_code,
      sessionId: r.session_id,
      data: r.room_data || {},
    }));
  }

  async save(room) {
    const data = {
      sessionId: room.sessionId || null,
      roomCode: room.roomCode,
      status: room.status,
      stateVersion: room.stateVersion,
      players: Object.fromEntries(
        Array.from(room.players.entries()).map(([playerId, p]) => [
          playerId,
          {
            playerId: p.playerId,
            name: p.name,
            playerTokenHash: p.playerTokenHash || null,
          },
        ]),
      ),
    };
    await this.pool.query(
      `INSERT INTO realtime_rooms (room_code, session_id, room_data)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (room_code) DO UPDATE SET
         session_id = EXCLUDED.session_id,
         room_data = EXCLUDED.room_data,
         updated_at = NOW()`,
      [room.roomCode, room.sessionId || null, JSON.stringify(data)],
    );
  }

  async delete(roomCode) {
    await this.pool.query('DELETE FROM realtime_rooms WHERE room_code = $1', [roomCode]);
  }
}

module.exports = RoomPersistence;
