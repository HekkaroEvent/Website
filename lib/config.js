'use strict';
/**
 * Configuration.
 *  - On Vercel everything comes from environment variables (the disk is read-only).
 *  - On your own computer, anything missing is generated into ./data so `npm start` just works.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const IS_VERCEL = !!process.env.VERCEL;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));

class ConfigError extends Error {}

function localSecret(file, make) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const p = path.join(DATA_DIR, file);
  if (fs.existsSync(p)) return { value: fs.readFileSync(p, 'utf8').trim(), created: false };
  const value = make();
  fs.writeFileSync(p, value + '\n', { mode: 0o600 });
  return { value, created: true };
}

let cfg = null;
function getConfig() {
  if (cfg) return cfg;
  let sessionSecret = process.env.SESSION_SECRET;
  let adminPassword = process.env.ADMIN_PASSWORD;
  let generatedPassword = false;
  let dbUrl = process.env.TURSO_DATABASE_URL;

  if (IS_VERCEL) {
    const missing = ['SESSION_SECRET', 'ADMIN_PASSWORD', 'TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN'].filter((k) => !process.env[k]);
    if (missing.length) throw new ConfigError(`Server is not configured yet. Missing environment variable(s): ${missing.join(', ')}`);
  } else {
    if (!sessionSecret) sessionSecret = localSecret('session.secret', () => crypto.randomBytes(48).toString('hex')).value;
    if (!adminPassword) {
      const r = localSecret('admin-password.txt', () => crypto.randomBytes(9).toString('base64url'));
      adminPassword = r.value; generatedPassword = r.created;
    }
    if (!dbUrl) { fs.mkdirSync(DATA_DIR, { recursive: true }); dbUrl = pathToFileURL(path.join(DATA_DIR, 'hekkaro.db')).href; }
  }

  cfg = {
    IS_VERCEL, DATA_DIR, dbUrl, dbToken: process.env.TURSO_AUTH_TOKEN || undefined,
    sessionSecret, adminPassword, generatedPassword,
    ipSalt: crypto.createHash('sha256').update('ip-salt:' + sessionSecret).digest('hex'),
    trustProxy: IS_VERCEL || process.env.TRUST_PROXY === '1',
    adminPasswordFromEnv: !!process.env.ADMIN_PASSWORD,
    usingFileDb: dbUrl.startsWith('file:'),
  };
  return cfg;
}

module.exports = { getConfig, ConfigError };
