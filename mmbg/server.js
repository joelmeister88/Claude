'use strict';
// MMBG server: serves the page, runs every game, records everything.
// Env: PORT (3000), DATABASE_URL (Postgres for records; otherwise files), GAMES_DIR, BOT_MS (pause before computer moves).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const {WebSocketServer} = require('ws');
const E = require('./engine'), bot = require('./bot'), {analyze} = require('./analysis'), statsPage = require('./stats-page');
const PORT = +(process.env.PORT || 3000), BOT_MS = +(process.env.BOT_MS || 900), DAY = 864e5, MAX_ROOMS = 200;
const PAGE = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
const CARDS = JSON.stringify(E.ROBOTS);
const rooms = new Map(); // code -> {code, mode, seats: [{name, token, bot}], game, rec, clients, timer}
let store;

// ---------- records ----------
function save(room) {
  const rec = room.rec; if (!rec) return;
  clearTimeout(room.saveT);
  room.saveT = setTimeout(() => flush(room), 400);
}
function flush(room) {
  clearTimeout(room.saveT); room.saveT = null;
  const {rec, game} = room;
  rec.updated = Date.now(); rec.turns = game.turn; rec.events = game.events; rec.trophies = game.players.map(p => p.trophies.length);
  if (game.phase == 'over' && !rec.finished) Object.assign(rec, {finished: Date.now(), winner: game.winner, reason: game.reason});
  // one write at a time per room, so an older copy can never land last
  const json = JSON.parse(JSON.stringify(rec));
  return room.writing = (room.writing || Promise.resolve()).then(() => store.save(json)).catch(e => console.error('Could not save game', rec.id, e.message));
}
const strip = ({auth, code, ...g}) => ({...g, names: undefined, events: g.events.map(({text, ...e}) => e)}); // no names, codes or tokens in exports

// ---------- rooms ----------
function newCode() { let c; do { c = Array.from({length: 4}, () => 'ABCDEFGHJKMNPQRSTUVWXYZ'[crypto.randomInt(23)]).join('') } while (rooms.has(c)); return c }
function startGame(room) {
  if (room.rec && room.saveT) flush(room);
  const seed = crypto.randomInt(2 ** 31), names = room.seats.map(s => s.name);
  room.game = E.createGame({seed, names});
  room.rec = {id: crypto.randomUUID(), rules: E.RULES, config: room.game.config, seed, mode: room.mode, names, bots: room.seats.map(s => !!s.bot), code: room.code, auth: room.seats.map(s => s.token || null),
    started: Date.now(), updated: Date.now(), finished: null, winner: null, reason: null, actions: [], notes: [], events: []};
  room.last = Date.now();
  changed(room);
}
function act(room, seat, a) {
  E.apply(room.game, seat, a);
  const now = Date.now();
  room.rec.actions.push({p: seat, a, ms: now - room.last, turn: room.game.turn}); room.last = now;
  changed(room);
}
function changed(room) {
  save(room); for (const c of room.clients) sendState(c);
  const who = E.waitingOn(room.game).find(p => room.seats[p].bot);
  clearTimeout(room.timer);
  if (who != null) room.timer = setTimeout(() => safely('bot', () => act(room, who, bot.choose(room.game, who))), BOT_MS);
}
const safely = (what, f) => { try { return f() } catch (e) { console.error('Error in ' + what + ':', e) } };
async function resume() { // rebuild unfinished games by replaying their moves
  for (const g of await store.recent(300)) {
    if (g.finished || g.rules != E.RULES || Date.now() - g.updated > DAY || rooms.has(g.code)) continue;
    safely('resume ' + g.id, () => {
      const game = E.createGame({seed: g.seed, names: g.names, config: g.config});
      for (const {p, a} of g.actions) E.apply(game, p, a);
      const room = {code: g.code, mode: g.mode, seats: g.names.map((name, i) => ({name, token: g.auth[i], bot: g.bots[i]})), game, rec: g, clients: new Set(), last: Date.now()};
      rooms.set(g.code, room); changed(room);
    });
  }
}
setInterval(() => { for (const [k, r] of rooms) if (!r.clients.size && Date.now() - (r.last || 0) > DAY) { clearTimeout(r.timer); rooms.delete(k) } }, 36e5).unref();

// ---------- http ----------
const HTML = {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:"};
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (req.method != 'GET') { res.writeHead(405); return res.end() }
    if (u.pathname == '/') { res.writeHead(200, HTML); return res.end(PAGE) }
    if (u.pathname == '/robots.json') { res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-cache'}); return res.end(CARDS) }
    if (u.pathname == '/healthz') return res.end('ok');
    if (u.pathname == '/stats' || u.pathname == '/games.json') {
      const mode = ['friend', 'bot'].includes(u.searchParams.get('mode')) ? u.searchParams.get('mode') : 'all';
      const games = (await store.recent(300)).filter(g => mode == 'all' || g.mode == mode);
      if (u.pathname == '/games.json') { res.writeHead(200, {'content-type': 'application/json', 'content-disposition': 'attachment; filename="mmbg-games.json"'}); return res.end(JSON.stringify(games.map(strip))) }
      const now = games.filter(g => g.rules == E.RULES);
      res.writeHead(200, HTML);
      return res.end(statsPage({mode, rules: E.RULES, older: games.length - now.length, stats: analyze(now), notes: games.flatMap(g => g.notes), kind: store.kind}));
    }
    res.writeHead(404); res.end('Not found');
  } catch (e) { console.error('Request failed:', e); if (!res.headersSent) res.writeHead(500); res.end('Something went wrong') }
});

// ---------- websockets ----------
const wss = new WebSocketServer({server, path: '/ws', maxPayload: 4096});
const send = (c, m) => { if (c.ws.readyState == 1) c.ws.send(JSON.stringify(m)) };
const clean = n => String(n || '').normalize('NFC').replace(/[^\p{L}\p{N} _.'-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 12);
function sendState(c) {
  const r = c.room, foe = r.seats[1 - c.seat];
  send(c, {t: 'state', code: r.code, mode: r.mode, v: r.rec ? r.rec.actions.length : 0, game: r.game ? E.view(r.game, c.seat) : null,
    foeHere: !!foe && (!!foe.bot || [...r.clients].some(x => x.seat != c.seat))});
}
function sit(c, room, seat) {
  leave(c); c.room = room; c.seat = seat; room.clients.add(c);
  send(c, {t: 'seat', code: room.code, token: room.seats[seat].token});
  for (const x of room.clients) sendState(x);
}
function leave(c) { const r = c.room; if (!r) return; r.clients.delete(c); c.room = null; for (const x of r.clients) sendState(x) }
function handle(c, m) {
  if (m.t == 'create') {
    if (rooms.size >= MAX_ROOMS) throw new Error('Too many games are open right now');
    const name = clean(m.name); if (!name) throw new Error('Enter your name first');
    const mode = m.mode == 'bot' ? 'bot' : 'friend', code = newCode();
    const room = {code, mode, seats: [{name, token: crypto.randomBytes(16).toString('hex')}], game: null, rec: null, clients: new Set(), last: Date.now()};
    if (mode == 'bot') room.seats.push({name: 'Computer', bot: true});
    rooms.set(code, room); sit(c, room, 0);
    if (mode == 'bot') startGame(room);
    return;
  }
  if (m.t == 'join') {
    const room = rooms.get(String(m.code || '').toUpperCase());
    if (!room) return send(c, {t: 'gone', code: m.code, error: 'That game is no longer open'});
    const mine = m.token ? room.seats.findIndex(s => s.token && s.token == m.token) : -1;
    if (mine >= 0) return sit(c, room, mine);
    if (room.seats.length > 1) return send(c, {t: 'gone', code: m.code, error: 'That game already has two players'});
    if (m.token && !m.name) return send(c, {t: 'needName', code: room.code, host: room.seats[0].name});
    let name = clean(m.name); if (!name) return send(c, {t: 'needName', code: room.code, host: room.seats[0].name});
    if (name.toLowerCase() == room.seats[0].name.toLowerCase()) name = name.slice(0, 10) + ' 2';
    room.seats.push({name, token: crypto.randomBytes(16).toString('hex')});
    sit(c, room, 1); return startGame(room);
  }
  if (m.t == 'leave') return leave(c);
  const r = c.room; if (!r || !r.game) return;
  if (m.t == 'act') {
    const a = m.a || {};
    // a tap on an out-of-date screen (or a double tap) must not become a second move
    if (m.v != r.rec.actions.length && !['lineup', 'concede'].includes(a.type)) return sendState(c);
    return act(r, c.seat, a);
  }
  if (m.t == 'note') { const text = String(m.text || '').trim().slice(0, 500); if (text && r.rec.notes.length < 100) { r.rec.notes.push({text, turn: r.game.turn, at: Date.now()}); save(r); send(c, {t: 'info', text: 'Note saved'}) } return }
  if (m.t == 'again' && r.game.phase == 'over') return startGame(r);
}
wss.on('connection', ws => {
  const c = {ws, room: null, seat: 0}; ws.alive = true;
  ws.on('pong', () => ws.alive = true); ws.on('error', () => {});
  ws.on('message', d => { let m; try { m = JSON.parse(d) } catch (e) { return } if (!m || typeof m != 'object') return; try { handle(c, m) } catch (e) { send(c, {t: 'error', text: e.message}); if (c.room) sendState(c) } });
  ws.on('close', () => leave(c));
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.alive) ws.terminate(); else { ws.alive = false; ws.ping() } } }, 25000).unref();

async function stop() { await Promise.all([...rooms.values()].filter(r => r.rec).map(flush)); process.exit(0) }
process.on('SIGTERM', stop); process.on('SIGINT', stop);
(async () => { store = await require('./store').open(); await resume(); server.listen(PORT, () => console.log(`MMBG on http://localhost:${PORT} (records: ${store.kind})`)) })()
  .catch(e => { console.error('Could not start:', e.message); process.exit(1) });
