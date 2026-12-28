'use strict';
// StrengthMax: a small Node server that serves the phone app and stores
// workouts in Postgres (Neon). One shared team PIN signs both lifters in.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const PIN = String(process.env.TEAM_PIN || '');
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const COLLS = new Set(['targets', 'sessions', 'practice', 'meta', 'habits', 'notes']);
const PUB = path.join(__dirname, 'public');

if (!process.env.DATABASE_URL) console.warn('DATABASE_URL is not set');
if (!PIN) console.warn('TEAM_PIN is not set: nobody can sign in');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? { rejectUnauthorized: true } : false,
  max: 5,
});

async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS docs (
    coll text NOT NULL, id text NOT NULL, data jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (coll, id))`);
}

// ---- auth: a signed cookie tied to the current PIN (changing the PIN signs everyone out)
const token = () => crypto.createHmac('sha256', SECRET).update('team:' + PIN).digest('base64url');
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function safeEq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const authed = req => !!PIN && safeEq(cookies(req).sm || '', token());

const tries = new Map(); // ip -> {n, t}
function limited(ip) {
  const now = Date.now(), r = tries.get(ip) || { n: 0, t: now };
  if (now - r.t > 10 * 60 * 1000) { r.n = 0; r.t = now; }
  r.n++; tries.set(ip, r);
  return r.n > 20;
}

// ---- helpers
function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'content-type': isObj ? 'application/json' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
function readJson(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(Object.assign(new Error('bad json'), { code: 400 })); } });
    req.on('error', reject);
  });
}
const newId = () => crypto.randomBytes(10).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) + Date.now().toString(36);
const isPlain = v => v && typeof v === 'object' && !Array.isArray(v);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css' };
function serveStatic(req, res, urlPath) {
  let p = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB + path.sep)) return send(res, 404, 'Not found');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    const ext = path.extname(file);
    const longCache = ext === '.png';
    res.writeHead(200, {
      'content-type': TYPES[ext] || 'application/octet-stream',
      'cache-control': longCache ? 'public, max-age=604800' : 'no-cache',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}

// ---- routes
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/healthz') return send(res, 200, 'ok');

    if (p === '/api/login' && req.method === 'POST') {
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      if (limited(ip)) return send(res, 429, { error: 'Too many tries. Wait 10 minutes.' });
      const { pin } = await readJson(req, 1024);
      if (!PIN || !safeEq(String(pin || '').trim(), PIN)) return send(res, 401, { error: 'Wrong PIN' });
      return send(res, 200, { ok: true }, { 'set-cookie': `sm=${token()}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${400 * 86400}` });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      return send(res, 200, { ok: true }, { 'set-cookie': 'sm=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
    }

    if (p.startsWith('/api/')) {
      if (!authed(req)) return send(res, 401, { error: 'Sign in' });

      if (p === '/api/data' && req.method === 'GET') {
        const { rows } = await pool.query('SELECT coll, id, data FROM docs ORDER BY coll, id');
        const out = { targets: [], sessions: [], practice: [], meta: [], habits: [], notes: [] };
        for (const r of rows) if (out[r.coll]) out[r.coll].push({ id: r.id, data: r.data });
        return send(res, 200, out);
      }

      let m = /^\/api\/docs\/([a-z]+)$/.exec(p);
      if (m && req.method === 'POST') {
        if (!COLLS.has(m[1])) return send(res, 404, { error: 'Unknown collection' });
        const data = await readJson(req);
        if (!isPlain(data)) return send(res, 400, { error: 'Expected an object' });
        const id = newId();
        await pool.query('INSERT INTO docs(coll, id, data) VALUES ($1, $2, $3)', [m[1], id, data]);
        return send(res, 200, { id });
      }
      m = /^\/api\/docs\/([a-z]+)\/([A-Za-z0-9_-]{1,64})$/.exec(p);
      if (m && req.method === 'PUT') {
        if (!COLLS.has(m[1])) return send(res, 404, { error: 'Unknown collection' });
        const data = await readJson(req);
        if (!isPlain(data)) return send(res, 400, { error: 'Expected an object' });
        await pool.query(`INSERT INTO docs(coll, id, data) VALUES ($1, $2, $3)
          ON CONFLICT (coll, id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [m[1], m[2], data]);
        return send(res, 200, { id: m[2] });
      }
      if (m && req.method === 'DELETE') {
        if (!COLLS.has(m[1])) return send(res, 404, { error: 'Unknown collection' });
        await pool.query('DELETE FROM docs WHERE coll = $1 AND id = $2', [m[1], m[2]]);
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Not found' });
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    send(res, 405, 'Method not allowed');
  } catch (e) {
    if (e && (e.code === 400 || e.code === 413)) return send(res, e.code, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Server error' });
  }
});

init()
  .catch(e => console.error('Database setup failed:', e.message))
  .finally(() => server.listen(PORT, () => console.log('StrengthMax listening on ' + PORT)));
