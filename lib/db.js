'use strict';
const { createClient } = require('@libsql/client');
const { getConfig } = require('./config');

let client = null;
let ready = null;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tasks (
     id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
     url TEXT NOT NULL, action_label TEXT NOT NULL DEFAULT 'Open', done_label TEXT NOT NULL DEFAULT 'I''ve done it',
     icon TEXT NOT NULL DEFAULT 'rocket', sort_order INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS players (
     id INTEGER PRIMARY KEY AUTOINCREMENT, token_hash TEXT NOT NULL UNIQUE, ip_hash TEXT, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS task_progress (
     player_id INTEGER NOT NULL, task_id INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER,
     PRIMARY KEY (player_id, task_id))`,
  `CREATE TABLE IF NOT EXISTS codes (
     id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, player_id INTEGER NOT NULL UNIQUE,
     ip_hash TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_codes_ip ON codes(ip_hash)`,
  `CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)`,
];

const SEED = [
  ['Join Discord', 'Hop into the Hekkaro community server.', 'https://discord.gg/pJEGgBhQQS', 'Join Discord', "I've Joined", 'discord'],
  ['Subscribe on YouTube', 'Subscribe to the HekkaroEvent channel.', 'https://www.youtube.com/@HekkaroEvent', 'Subscribe', "I've Subscribed", 'youtube'],
  ['Follow on Instagram', 'Follow @hekkaroevent for event drops.', 'https://www.instagram.com/hekkaroevent/', 'Follow', "I've Followed", 'instagram'],
];

async function init(db, cfg) {
  if (cfg.usingFileDb) await db.execute('PRAGMA journal_mode = WAL');
  await db.batch(SCHEMA.map((sql) => ({ sql, args: [] })), 'write');
  // Seed the starter tasks exactly once, even if several cold starts race (INSERT OR IGNORE is atomic).
  const r = await db.execute({ sql: `INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded', '1')`, args: [] });
  if (r.rowsAffected === 1) {
    const t = Date.now();
    await db.batch(SEED.map((s, i) => ({
      sql: 'INSERT INTO tasks (title, description, url, action_label, done_label, icon, sort_order, created_at) VALUES (?,?,?,?,?,?,?,?)',
      args: [...s, i + 1, t],
    })), 'write');
  }
}

/** Returns the shared database client (creating tables on first use). */
function getDb() {
  if (!ready) {
    const cfg = getConfig();
    client = createClient({ url: cfg.dbUrl, authToken: cfg.dbToken });
    ready = init(client, cfg).catch((e) => { ready = null; client = null; throw e; });
  }
  return ready.then(() => client);
}

module.exports = { getDb };
