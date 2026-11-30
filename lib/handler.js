'use strict';
/**
 * All API logic. Used by:
 *   - api/[...path].js  (Vercel serverless function)
 *   - server.js         (local development / any normal Node host)
 */
const crypto = require('node:crypto');
const { getConfig, ConfigError } = require('./config');
const { getDb } = require('./db');

let cfg; let db;
const now = () => Date.now();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const rows = async (sql, args = []) => (await db.execute({ sql, args })).rows;
const row = async (sql, args = []) => (await rows(sql, args))[0];
const exec = (sql, args = []) => db.execute({ sql, args });

const DEFAULT_SETTINGS = {
  site_name: 'HekkaroEvent',
  headline: 'Complete Tasks. Unlock Rewards.',
  subtitle: 'Complete all social tasks to unlock your exclusive Minecraft Event Code!',
  code_prefix: 'Event',
  code_length: '7',
  min_seconds: '6',
  max_codes_per_ip: '10',
};
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L

function generateCode(prefix, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return prefix + s;
}

/* ───────── request helpers ───────── */
function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function clientIp(req) {
  if (cfg.trustProxy) {
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '';
}
const ipHash = (req) => sha256(cfg.ipSalt + clientIp(req));

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch {} }
  }
  return out;
}
function setCookie(res, req, name, value, { maxAge } = {}) {
  const secure = req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https';
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax', 'HttpOnly'];
  if (secure) parts.push('Secure');
  if (maxAge != null) parts.push(`Max-Age=${maxAge}`);
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, parts.join('; ')) : parts.join('; '));
}

/** Rate limit stored in the database so it works across serverless instances. */
async function rateLimit(req, bucket, max, windowMs) {
  const key = bucket + ':' + clientIp(req);
  const t = now();
  const r = await row(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN rate_limits.reset_at < ? THEN 1 ELSE rate_limits.count + 1 END,
       reset_at = CASE WHEN rate_limits.reset_at < ? THEN ? ELSE rate_limits.reset_at END
     RETURNING count`, [key, t + windowMs, t, t, t + windowMs]);
  if (Math.random() < 0.02) exec('DELETE FROM rate_limits WHERE reset_at < ?', [t]).catch(() => {});
  return Number(r.count) <= max;
}

/* ───────── settings / players / state ───────── */
async function setSetting(k, v) {
  await exec('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, String(v)]);
}

async function getPlayer(req, res, create) {
  const token = parseCookies(req).hk_pid;
  if (token && /^[A-Za-z0-9_-]{20,80}$/.test(token)) {
    const p = await row('SELECT * FROM players WHERE token_hash = ?', [sha256(token)]);
    if (p) return p;
  }
  if (!create) return null;
  const fresh = crypto.randomBytes(32).toString('base64url');
  await exec('INSERT INTO players (token_hash, ip_hash, created_at) VALUES (?,?,?)', [sha256(fresh), ipHash(req), now()]);
  const p = await row('SELECT * FROM players WHERE token_hash = ?', [sha256(fresh)]);
  setCookie(res, req, 'hk_pid', fresh, { maxAge: 60 * 60 * 24 * 365 * 2 });
  return p;
}

/** One round trip: settings + live tasks + this player's progress + this player's code. */
async function loadState(player) {
  const pid = player ? player.id : -1;
  const [s, t, pr, c] = await db.batch([
    { sql: 'SELECT key, value FROM settings', args: [] },
    { sql: 'SELECT * FROM tasks WHERE enabled = 1 ORDER BY sort_order, id', args: [] },
    { sql: 'SELECT * FROM task_progress WHERE player_id = ?', args: [pid] },
    { sql: 'SELECT code FROM codes WHERE player_id = ?', args: [pid] },
  ], 'read');
  const settings = { ...DEFAULT_SETTINGS };
  for (const r of s.rows) settings[r.key] = r.value;
  const progress = new Map(pr.rows.map((r) => [Number(r.task_id), r]));
  const code = c.rows[0] ? c.rows[0].code : null;

  let activeFound = false; let completed = 0;
  const list = t.rows.map((r) => {
    const id = Number(r.id); const p = progress.get(id);
    let status;
    if (p && p.completed_at) { status = 'completed'; completed++; }
    else if (!activeFound) { status = 'active'; activeFound = true; }
    else status = 'locked';
    const o = { id, title: r.title, description: r.description, icon: r.icon, actionLabel: r.action_label, doneLabel: r.done_label, status };
    if (status !== 'locked') o.url = r.url; // never leak locked links
    if (status === 'active' && p && p.started_at) {
      o.started = true;
      o.remainingMs = Math.max(0, Number(p.started_at) + Number(settings.min_seconds) * 1000 - now());
    }
    return o;
  });
  const total = list.length;
  return {
    settings,
    state: {
      site: { name: settings.site_name, headline: settings.headline, subtitle: settings.subtitle },
      tasks: list, total, completed,
      percent: total ? Math.round((completed / total) * 100) : 0,
      allDone: total > 0 && completed === total,
      code,
    },
  };
}

/* ───────── player API ───────── */
const api = {
  'GET /api/state': async (req, res) => {
    const player = await getPlayer(req, res, true);
    send(res, 200, (await loadState(player)).state);
  },

  'POST /api/tasks/:id/start': async (req, res, { id }) => {
    const player = await getPlayer(req, res, true);
    const t = (await loadState(player)).state.tasks.find((x) => x.id === id);
    if (!t) return send(res, 404, { error: 'Task not found.' });
    if (t.status === 'locked') return send(res, 403, { error: 'Finish the previous task first.' });
    if (t.status === 'active') {
      await exec(
        `INSERT INTO task_progress (player_id, task_id, started_at) VALUES (?,?,?)
         ON CONFLICT(player_id, task_id) DO UPDATE SET started_at = COALESCE(task_progress.started_at, excluded.started_at)`,
        [player.id, id, now()]);
    }
    send(res, 200, (await loadState(player)).state);
  },

  'POST /api/tasks/:id/complete': async (req, res, { id }) => {
    const player = await getPlayer(req, res, false);
    if (!player) return send(res, 400, { error: 'Open the task link first.' });
    const { state } = await loadState(player);
    const t = state.tasks.find((x) => x.id === id);
    if (!t) return send(res, 404, { error: 'Task not found.' });
    if (t.status === 'locked') return send(res, 403, { error: 'Finish the previous task first.' });
    if (t.status === 'completed') return send(res, 200, state);
    if (!t.started) return send(res, 409, { error: 'Open the task link first, then come back and confirm.' });
    if (t.remainingMs > 0) return send(res, 429, { error: `Give it a moment - confirm again in ${Math.ceil(t.remainingMs / 1000)}s.`, remainingMs: t.remainingMs });
    await exec('UPDATE task_progress SET completed_at = ? WHERE player_id = ? AND task_id = ? AND completed_at IS NULL', [now(), player.id, id]);
    send(res, 200, (await loadState(player)).state);
  },

  'POST /api/claim': async (req, res) => {
    if (!(await rateLimit(req, 'claim', 120, 60_000))) return send(res, 429, { error: 'Too many attempts. Wait a minute and try again.' });
    const player = await getPlayer(req, res, false);
    if (!player) return send(res, 403, { error: 'Complete all tasks first.' });

    const existing = await row('SELECT code FROM codes WHERE player_id = ?', [player.id]);
    if (existing) return send(res, 200, { ...(await loadState(player)).state, existing: true });

    const { state, settings } = await loadState(player);
    if (!state.allDone) return send(res, 403, { error: 'Complete all tasks to unlock your code.' });

    const cap = Number(settings.max_codes_per_ip) || 0;
    if (cap > 0) {
      const n = Number((await row('SELECT COUNT(*) AS n FROM codes WHERE ip_hash = ?', [ipHash(req)])).n);
      if (n >= cap) return send(res, 429, { error: 'This network has reached its code limit. Ask the host for help.' });
    }

    // The database enforces uniqueness (UNIQUE code, UNIQUE player_id), so races and collisions are safe.
    const len = Math.min(16, Math.max(5, Number(settings.code_length) || 7));
    let made = false;
    for (let i = 0; i < 25 && !made; i++) {
      try {
        await exec('INSERT INTO codes (code, player_id, ip_hash, created_at) VALUES (?,?,?,?)',
          [generateCode(settings.code_prefix, len), player.id, ipHash(req), now()]);
        made = true;
      } catch (e) {
        if (!/UNIQUE|CONSTRAINT/i.test(String(e.message) + String(e.code))) throw e;
        if (await row('SELECT code FROM codes WHERE player_id = ?', [player.id])) break; // double-click race: already has one
      }
    }
    const final = (await loadState(player)).state;
    if (!final.code) return send(res, 500, { error: 'Could not create your code. Please try again.' });
    send(res, 200, { ...final, existing: !made });
  },
};

/* ───────── admin API ───────── */
const signSession = (exp) => exp + '.' + crypto.createHmac('sha256', cfg.sessionSecret).update(String(exp)).digest('base64url');
function isAdmin(req) {
  const v = parseCookies(req).hk_admin; if (!v) return false;
  const [exp, sig] = v.split('.'); if (!exp || !sig) return false;
  const good = crypto.createHmac('sha256', cfg.sessionSecret).update(exp).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(good);
  return a.length === b.length && crypto.timingSafeEqual(a, b) && Number(exp) > now();
}
const safeEq = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

function validateTask(b) {
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  const t = {
    title: str(b.title, 80), description: str(b.description, 200), url: str(b.url, 500),
    action_label: str(b.actionLabel, 40) || 'Open', done_label: str(b.doneLabel, 40) || "I've done it",
    icon: str(b.icon, 200) || 'rocket', enabled: b.enabled === false || b.enabled === 0 ? 0 : 1,
  };
  if (!t.title) return { error: 'Title is required.' };
  if (!/^https?:\/\/.+/i.test(t.url)) return { error: 'Link must start with http:// or https://' };
  if (!/^[a-z0-9_-]+$/i.test(t.icon) && !/^https:\/\/.+/i.test(t.icon)) return { error: 'Icon must be a built-in icon name or an https:// image URL.' };
  return { t };
}
const taskOut = (r) => ({ id: Number(r.id), title: r.title, description: r.description, url: r.url, actionLabel: r.action_label, doneLabel: r.done_label, icon: r.icon, enabled: !!Number(r.enabled), order: Number(r.sort_order) });
const getSettings = async () => { const s = { ...DEFAULT_SETTINGS }; for (const r of await rows('SELECT key, value FROM settings')) s[r.key] = r.value; delete s.seeded; return s; };

const admin = {
  'POST /api/admin/login': async (req, res, _p, body) => {
    if (!(await rateLimit(req, 'login', 8, 5 * 60_000))) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    if (!safeEq(body.password || '', cfg.adminPassword)) return send(res, 401, { error: 'Wrong password.' });
    setCookie(res, req, 'hk_admin', signSession(now() + 12 * 3600_000), { maxAge: 12 * 3600 });
    send(res, 200, { ok: true });
  },
  'POST /api/admin/logout': (req, res) => { setCookie(res, req, 'hk_admin', '', { maxAge: 0 }); send(res, 200, { ok: true }); },
  'GET /api/admin/me': (req, res) => send(res, 200, { ok: true }),

  'GET /api/admin/tasks': async (req, res) => send(res, 200, { tasks: (await rows('SELECT * FROM tasks ORDER BY sort_order, id')).map(taskOut) }),
  'POST /api/admin/tasks': async (req, res, _p, body) => {
    const { t, error } = validateTask(body);
    if (error) return send(res, 400, { error });
    const max = Number((await row('SELECT COALESCE(MAX(sort_order),0) AS m FROM tasks')).m);
    const r = await exec('INSERT INTO tasks (title, description, url, action_label, done_label, icon, sort_order, enabled, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [t.title, t.description, t.url, t.action_label, t.done_label, t.icon, max + 1, t.enabled, now()]);
    send(res, 201, { task: taskOut(await row('SELECT * FROM tasks WHERE id = ?', [Number(r.lastInsertRowid)])) });
  },
  'PUT /api/admin/tasks/:id': async (req, res, { id }, body) => {
    const { t, error } = validateTask(body);
    if (error) return send(res, 400, { error });
    const r = await exec('UPDATE tasks SET title=?, description=?, url=?, action_label=?, done_label=?, icon=?, enabled=? WHERE id=?',
      [t.title, t.description, t.url, t.action_label, t.done_label, t.icon, t.enabled, id]);
    if (!r.rowsAffected) return send(res, 404, { error: 'Task not found.' });
    send(res, 200, { task: taskOut(await row('SELECT * FROM tasks WHERE id = ?', [id])) });
  },
  'DELETE /api/admin/tasks/:id': async (req, res, { id }) => {
    await db.batch([{ sql: 'DELETE FROM task_progress WHERE task_id = ?', args: [id] }, { sql: 'DELETE FROM tasks WHERE id = ?', args: [id] }], 'write');
    send(res, 200, { ok: true });
  },
  'POST /api/admin/tasks/reorder': async (req, res, _p, body) => {
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isInteger) : [];
    await db.batch(ids.map((id, i) => ({ sql: 'UPDATE tasks SET sort_order = ? WHERE id = ?', args: [i + 1, id] })), 'write');
    send(res, 200, { ok: true });
  },

  'GET /api/admin/settings': async (req, res) => send(res, 200, { settings: await getSettings() }),
  'PUT /api/admin/settings': async (req, res, _p, body) => {
    const clean = {};
    const s = (k, max) => { if (body[k] != null) clean[k] = String(body[k]).trim().slice(0, max); };
    s('site_name', 60); s('headline', 120); s('subtitle', 240);
    if (body.code_prefix != null) {
      const p = String(body.code_prefix).trim();
      if (!/^[A-Za-z0-9_-]{0,12}$/.test(p)) return send(res, 400, { error: 'Code prefix: up to 12 letters, numbers, - or _.' });
      clean.code_prefix = p;
    }
    const num = (k, lo, hi, label) => {
      if (body[k] == null) return null;
      const n = Number(body[k]);
      if (!Number.isInteger(n) || n < lo || n > hi) return `${label} must be a whole number from ${lo} to ${hi}.`;
      clean[k] = String(n); return null;
    };
    const err = num('code_length', 5, 16, 'Code length') || num('min_seconds', 0, 120, 'Wait time') || num('max_codes_per_ip', 0, 10000, 'Codes per network');
    if (err) return send(res, 400, { error: err });
    for (const [k, v] of Object.entries(clean)) await setSetting(k, v);
    send(res, 200, { settings: await getSettings() });
  },

  'GET /api/admin/stats': async (req, res) => {
    const [p, c, d, t] = await db.batch([
      { sql: 'SELECT COUNT(*) AS n FROM players', args: [] },
      { sql: 'SELECT COUNT(*) AS n FROM codes', args: [] },
      { sql: 'SELECT COUNT(*) AS n FROM codes WHERE created_at > ?', args: [now() - 86400_000] },
      { sql: `SELECT t.id, t.title, t.enabled, COUNT(p.completed_at) AS done FROM tasks t
              LEFT JOIN task_progress p ON p.task_id = t.id GROUP BY t.id ORDER BY t.sort_order, t.id`, args: [] },
    ], 'read');
    send(res, 200, {
      players: Number(p.rows[0].n), codes: Number(c.rows[0].n), codesToday: Number(d.rows[0].n),
      tasks: t.rows.map((r) => ({ id: Number(r.id), title: r.title, enabled: !!Number(r.enabled), done: Number(r.done) })),
    });
  },
  'GET /api/admin/codes': async (req, res) => send(res, 200, { codes: (await rows('SELECT code, created_at FROM codes ORDER BY id DESC LIMIT 500')).map((r) => ({ code: r.code, createdAt: Number(r.created_at) })) }),
  'GET /api/admin/codes.csv': async (req, res) => {
    const list = await rows('SELECT code, created_at FROM codes ORDER BY id');
    const csv = 'code,created_at\n' + list.map((r) => `${r.code},${new Date(Number(r.created_at)).toISOString()}`).join('\n') + '\n';
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="hekkaro-codes.csv"', 'Cache-Control': 'no-store' });
    res.end(csv);
  },
};

/* ───────── router ───────── */
const routes = [];
for (const [k, h] of Object.entries({ ...api, ...admin })) {
  const [method, p] = k.split(' ');
  const keys = [];
  const re = new RegExp('^' + p.replace(/\./g, '\\.').replace(/:([a-z]+)/g, (_, n) => { keys.push(n); return '(\\d+)'; }) + '/?$');
  routes.push({ method, re, keys, h, admin: p.startsWith('/api/admin/') && p !== '/api/admin/login' });
}

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) { // Vercel pre-parses JSON bodies
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    const s = Buffer.isBuffer(req.body) ? req.body.toString() : String(req.body);
    try { return s ? JSON.parse(s) : {}; } catch { throw new Error('bad json'); }
  }
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 20_000) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

async function handler(req, res) {
  try {
    cfg = getConfig();
    db = await getDb();
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const route = routes.find((r) => r.method === req.method && r.re.test(pathname));
    if (!route) return send(res, 404, { error: 'Not found' });
    if (route.admin && !isAdmin(req)) return send(res, 401, { error: 'Not signed in.' });
    if (req.method !== 'GET') { // basic CSRF guard: same-origin requests only
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Bad origin.' });
    }
    const m = pathname.match(route.re);
    const params = {}; route.keys.forEach((k, i) => (params[k] = Number(m[i + 1])));
    const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);
    await route.h(req, res, params, body);
  } catch (e) {
    if (res.headersSent) return;
    if (e instanceof ConfigError) return send(res, 500, { error: e.message });
    if (e.message === 'bad json' || e.message === 'too large') return send(res, 400, { error: 'Bad request.' });
    console.error(e);
    send(res, 500, { error: 'Something went wrong on the server. Please try again.' });
  }
}

module.exports = handler;
