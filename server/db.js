'use strict';

const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data.db');
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS readings (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    ts           INTEGER NOT NULL,          -- epoch ms de recepción
    temp_c       REAL,
    output_state TEXT,                      -- 'on' | 'off'
    rssi         INTEGER,
    ssid         TEXT,
    ip           TEXT,
    uptime_ms    INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_readings_ts ON readings(ts);

  -- Estado deseado del output (una sola fila, id = 1)
  CREATE TABLE IF NOT EXISTS desired (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    output     TEXT,                        -- 'on' | 'off' | NULL (sin comando)
    updated_at INTEGER
  );

  INSERT OR IGNORE INTO desired (id, output, updated_at) VALUES (1, NULL, 0);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT,
    lowC REAL,
    highC REAL,
    lowDraft REAL,
    highDraft REAL,
    lowActive INTEGER NOT NULL DEFAULT 0,
    highActive INTEGER NOT NULL DEFAULT 0
  );
  INSERT OR IGNORE INTO alerts (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS alert_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    kind TEXT NOT NULL,
    threshold REAL NOT NULL,
    temp_c REAL NOT NULL,
    ts INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL DEFAULT 0
  );
`);

const getAlerts = db.prepare('SELECT * FROM alerts WHERE id = 1');
const setAlerts = db.prepare(`
  UPDATE alerts SET email = @email, lowDraft = @lowDraft, highDraft = @highDraft,
    lowActive = CASE WHEN lowC IS @lowC THEN lowActive ELSE 0 END,
    highActive = CASE WHEN highC IS @highC THEN highActive ELSE 0 END,
    lowC = @lowC, highC = @highC WHERE id = 1
`);
const setActive = db.prepare(
  'UPDATE alerts SET lowActive = ?, highActive = ? WHERE id = 1'
);
const enqueue = db.prepare(`
  INSERT INTO alert_queue (email, kind, threshold, temp_c, ts)
  VALUES (@email, @kind, @threshold, @temp_c, @ts)
`);
const nextAlert = db.prepare(
  'SELECT * FROM alert_queue WHERE next_at <= ? ORDER BY id LIMIT 1'
);
const removeAlert = db.prepare('DELETE FROM alert_queue WHERE id = ?');
const retryAlert = db.prepare(
  'UPDATE alert_queue SET attempts = attempts + 1, next_at = ? WHERE id = ?'
);

const stmtInsert = db.prepare(`
  INSERT INTO readings (ts, temp_c, output_state, rssi, ssid, ip, uptime_ms)
  VALUES (@ts, @temp_c, @output_state, @rssi, @ssid, @ip, @uptime_ms)
`);

const stmtLatest = db.prepare(`SELECT * FROM readings ORDER BY ts DESC LIMIT 1`);

const stmtHistory = db.prepare(`
  SELECT ts, temp_c, output_state FROM readings
  WHERE ts >= @since ORDER BY ts ASC
`);

const stmtGetDesired = db.prepare(`SELECT output, updated_at FROM desired WHERE id = 1`);
const stmtSetDesired = db.prepare(`UPDATE desired SET output = @output, updated_at = @updated_at WHERE id = 1`);

// Limpieza opcional: borra lecturas más viejas que N días
const stmtPrune = db.prepare(`DELETE FROM readings WHERE ts < @cutoff`);

const insertReading = db.transaction((r) => {
  stmtInsert.run({
    ts: r.ts,
    temp_c: r.temp_c ?? null,
    output_state: r.output_state ?? null,
    rssi: r.rssi ?? null,
    ssid: r.ssid ?? null,
    ip: r.ip ?? null,
    uptime_ms: r.uptime_ms ?? null,
  });

  if (!Number.isFinite(r.temp_c)) return;
  const { email, lowC, highC, lowActive, highActive } = getAlerts.get();
  const low = Number(lowC !== null && r.temp_c <= lowC);
  const high = Number(highC !== null && r.temp_c >= highC);
  const event = { email, temp_c: r.temp_c, ts: r.ts };
  if (low && !lowActive) enqueue.run({ ...event, kind: 'baja', threshold: lowC });
  if (high && !highActive) enqueue.run({ ...event, kind: 'alta', threshold: highC });
  if (low !== lowActive || high !== highActive) setActive.run(low, high);
});

module.exports = {
  insertReading,
  getAlerts() {
    const { email, lowC, highC, lowDraft, highDraft } = getAlerts.get();
    return { email, lowC, highC, lowDraft, highDraft };
  },
  setAlerts: (settings) => setAlerts.run(settings),
  nextAlert: () => nextAlert.get(Date.now()),
  removeAlert: (id) => removeAlert.run(id),
  retryAlert: (id, nextAt) => retryAlert.run(nextAt, id),
  latestReading() {
    return stmtLatest.get() || null;
  },
  history(sinceMs) {
    return stmtHistory.all({ since: sinceMs });
  },
  getDesired() {
    return stmtGetDesired.get();
  },
  setDesired(output) {
    return stmtSetDesired.run({ output, updated_at: Date.now() });
  },
  prune(cutoffMs) {
    return stmtPrune.run({ cutoff: cutoffMs });
  },
};
