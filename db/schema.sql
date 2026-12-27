-- SIRIUS ReadyBay PostgreSQL Schema (compatible with Neon PostgreSQL)

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('nurse', 'tech')),
  department TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('Infusion pump', 'Patient monitor', 'Wheelchair')),
  status TEXT NOT NULL CHECK (status IN ('Ready', 'In use', 'To be cleaned', 'Calibration due', 'Not found')),
  location TEXT NOT NULL,
  floor INTEGER NOT NULL DEFAULT 0,
  calibration_due DATE,
  calibration_not_needed BOOLEAN NOT NULL DEFAULT FALSE,
  cleaned_at TIMESTAMPTZ,
  cleaned_label TEXT NOT NULL DEFAULT 'Not yet',
  held_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  held_by_name TEXT,
  last_expected_location TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_history (
  id SERIAL PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_device_history_device_created
  ON device_history (device_id, created_at DESC);

CREATE TABLE IF NOT EXISTS device_requests (
  id SERIAL PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('Infusion pump', 'Patient monitor', 'Wheelchair')),
  requested_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  requested_by_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  fulfilled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_device_requests_open
  ON device_requests (status, created_at DESC);
