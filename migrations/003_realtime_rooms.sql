CREATE TABLE IF NOT EXISTS realtime_rooms (
  room_code VARCHAR(12) PRIMARY KEY,
  session_id VARCHAR(50),
  room_data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_realtime_rooms_session_id
  ON realtime_rooms (session_id);
