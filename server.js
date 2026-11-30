/**
 * HekkaroEvent - local / traditional Node server.
 * Serves the website from ./public and the API from lib/handler.js (the same code Vercel runs).
 *
 *   npm install
 *   npm start      →  http://localhost:3000
 *
 * Without TURSO_DATABASE_URL it stores data in ./data/hekkaro.db, so no setup is needed locally.
 */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const handler = require('./lib/handler');
const { getConfig } = require('./lib/config');
const { getDb } = require('./lib/db');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg']);
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const fileCache = new Map();

function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/admin') pathname = '/admin.html';
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  let entry = fileCache.get(file);
  if (!entry) {
    let st; try { st = fs.statSync(file); } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    if (!st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(file).toLowerCase();
    const raw = fs.readFileSync(file);
    entry = { ext, raw, gz: COMPRESSIBLE.has(ext) ? zlib.gzipSync(raw, { level: 9 }) : null, etag: '"' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16) + '"' };
    fileCache.set(file, entry);
  }
  const headers = {
    'Content-Type': MIME[entry.ext] || 'application/octet-stream',
    'Cache-Control': /\/(fonts|assets)\//.test(pathname) ? 'public, max-age=2592000, immutable' : 'no-cache',
    ETag: entry.etag, Vary: 'Accept-Encoding',
  };
  if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); return res.end(); }
  const useGz = entry.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (useGz) headers['Content-Encoding'] = 'gzip';
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : useGz ? entry.gz : entry.raw);
}

const server = http.createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (pathname.startsWith('/api/')) return handler(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  serveStatic(req, res, pathname);
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} is already in use. Close the other program or run with a different port, e.g.  PORT=3001 npm start\n`);
  else console.error(e);
  process.exit(1);
});

(async () => {
  try {
    const cfg = getConfig();
    await getDb(); // creates the tables and the starter tasks on first run
    server.listen(PORT, () => {
      console.log(`\n  HekkaroEvent is running`);
      console.log(`  Website  → http://localhost:${PORT}`);
      console.log(`  Admin    → http://localhost:${PORT}/admin`);
      if (cfg.adminPasswordFromEnv) console.log('  Password → (from ADMIN_PASSWORD)');
      else console.log(`  Password → ${cfg.adminPassword}   ${cfg.generatedPassword ? '(generated now, also saved in data/admin-password.txt)' : '(saved in data/admin-password.txt)'}`);
      console.log(`  Database → ${cfg.usingFileDb ? 'local file data/hekkaro.db' : 'Turso (remote)'}`);
      console.log('\n  Open the Website link above in your browser. Do not open index.html by double-clicking it.\n');
    });
  } catch (e) {
    console.error('\n  Could not start:', e.message, '\n');
    process.exit(1);
  }
})();
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
