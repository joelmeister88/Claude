// End-to-end: real server, phone-sized browsers, records and restart. Run: node test/e2e.spec.mjs [folder for screenshots]
import {chromium} from 'playwright';
import {spawn} from 'child_process';
import {mkdtempSync, readdirSync, readFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';
import {createRequire} from 'module';
const E = createRequire(import.meta.url)('../engine.js');
const root = new URL('..', import.meta.url).pathname, dir = mkdtempSync(join(tmpdir(), 'mmbg-')), shots = process.argv[2];
const PORT = 4000 + Math.floor(Math.random() * 1000), URL_ = `http://localhost:${PORT}/`;
let fails = 0, srv; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++ };
async function start() {
  srv = spawn('node', ['server.js'], {cwd: root, env: {...process.env, PORT, GAMES_DIR: dir, BOT_MS: 5}, stdio: ['ignore', 'pipe', 'inherit']});
  await new Promise(r => srv.stdout.on('data', d => String(d).includes('MMBG on') && r()));
}
const stop = async () => { srv.kill('SIGTERM'); await new Promise(r => srv.on('exit', r)) };
process.on('exit', () => srv && srv.kill());
await start();
const browser = await chromium.launch(process.env.CHROMIUM ? {executablePath: process.env.CHROMIUM} : {});
async function phone() {
  const ctx = await browser.newContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, deviceScaleFactor: 2}), p = await ctx.newPage(), errs = [], states = []; ctx.setDefaultTimeout(5000);
  p.on('pageerror', e => errs.push(e.message)); p.on('console', m => m.type() == 'error' && errs.push(m.text()));
  p.on('websocket', w => w.on('framereceived', f => { const m = JSON.parse(f.payload); if (m.t == 'state' && m.game) states.push(m) }));
  await p.goto(URL_);
  return {p, errs, states, v: () => p.evaluate(() => V)};
}
const shot = async (x, n) => shots && x.p.screenshot({path: join(shots, n + '.png')});
const settle = p => p.waitForTimeout(60);
const mine = v => v && v.waiting.includes(v.me);

// Play one decision through the screen: attack if possible, otherwise power, otherwise end the turn
async function step(x) {
  const {p} = x, v = await x.v(); if (!mine(v)) return false;
  const L = t => v.legal.filter(a => a.type == t);
  const use = async (id, text) => { await p.click(`[data-id="${id}"]`); await p.click(`#sheet button:has-text("${text}")`); while (await p.evaluate(() => !!mode)) await p.click('.r.pick:not(.sel)') };
  if (v.phase == 'draft') await use(v.legal[0].robot, 'Pick');
  else if (v.phase == 'lineup') { for (const id of v.legal[0].robots) await p.click(`[data-id="${id}"]`); await p.click('#bar .go') }
  else if (v.choice) await use(v.legal[0].robot, 'Choose');
  else if (v.phase == 'draw') await p.click('#bar .go');
  else if (L('power').some(a => v.you.active.includes(a.robot))) await use(L('power').find(a => v.you.active.includes(a.robot)).robot, 'Give a power');
  else if (L('defend').length && !x.defended) { x.defended = 1; await use(L('defend')[0].robot, 'Defend') }
  else if (L('attack').length) await use(L('attack')[0].robot, 'Attack');
  else if (L('defy').length) await use('proto-man', 'Defiance');
  else await p.click('#bar button:has-text("End turn")');
  await settle(p); return true;
}

const A = await phone(), B = await phone();
await shot(A, '1-home');
await A.p.fill('#nm', 'Ann'); await A.p.click('text=Play a friend'); await A.p.waitForSelector('.code');
const code = await A.p.textContent('.code'); ok(/^[A-Z]{4}$/.test(code), 'creating a game shows a code');
await B.p.goto(URL_ + '?g=' + code); await B.p.waitForSelector('text=Ann invited you'); await B.p.fill('#nm', 'Ben'); await B.p.click('text=Join game');
await A.p.waitForSelector('text=Available'); ok(true, 'the game starts when the friend joins');
await shot(A, '2-draft');
const C3 = await phone(); await C3.p.fill('#nm', 'Cat'); await C3.p.fill('#cd', code); await C3.p.click('[data-a=code]'); await C3.p.waitForSelector('text=already has two players'); ok(true, 'a third person cannot join');

let guard = 0;
while (guard++ < 60) { const v = await A.v(); if (v.phase == 'lineup') break; for (const x of [A, B]) await step(x) }
await shot(A, '3-lineup');
for (let i = 0; i < 60; i++) { for (const x of [A, B]) await step(x); if ((await A.v()).turn >= 6 && (await A.v()).phase == 'main') break }
const v = await A.v(); ok(v.turn >= 6, 'two people play turns by tapping'); 
const act = mine(v) ? A : B; await shot(act, '4-battle');
await act.p.click('.line:nth-of-type(5) .r, .say ~ .line .r'); await shot(act, '5-robot'); await act.p.click('[data-a=shut]');
ok(await A.p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side of the screen');
ok(![...A.states, ...B.states].some(s => /"seed"|"rng"|"offered"/.test(JSON.stringify(s))), 'hidden information is never sent');

await A.p.click('[data-a=note]'); await A.p.fill('#nt', 'Wood Man <b>too strong</b>'); await A.p.click('[data-a=saveNote]'); await A.p.waitForSelector('text=Note saved');
const before = await A.v(); await stop(); await start();
await A.p.waitForFunction(() => ws.readyState == 1 && S, null, {timeout: 10000}); await A.p.waitForTimeout(300);
const after = await A.v(); ok(after.turn == before.turn && JSON.stringify(after.robots) == JSON.stringify(before.robots), 'a server restart resumes the same game');
await B.p.waitForFunction(() => ws.readyState == 1); await B.p.waitForTimeout(300);
await A.p.click('[data-a=menu]'); await A.p.click('[data-a=give]'); await A.p.click('[data-a=reallyGive]'); await B.p.waitForSelector('text=You win!'); ok(true, 'conceding ends the game');
await B.p.click('text=Play again'); await A.p.waitForSelector('text=Available'); ok(true, 'play again starts a new game');

const M = await phone(); await M.p.fill('#nm', 'Mia'); await M.p.click('text=Play the computer');
for (let i = 0; i < 900; i++) { const g = await M.v(); if (g && g.phase == 'over') break; if (!await step(M)) await M.p.waitForTimeout(40) }
ok((await M.v()).phase == 'over', 'a whole game against the computer plays to the end'); await shot(M, '6-over');
await M.p.waitForTimeout(700);
const recs = readdirSync(dir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(dir, f)))), full = recs.find(r => r.mode == 'bot');
ok(full.finished && full.reason == 'trophies' && full.events.length > 100, 'the finished game is recorded');
const re = E.createGame({seed: full.seed, names: full.names, config: full.config}); for (const {p, a} of full.actions) E.apply(re, p, a);
ok(JSON.stringify(re.events) == JSON.stringify(full.events), 'a recorded game replays exactly');
await M.p.goto(URL_ + 'stats'); const st = await M.p.content(); ok(st.includes('Against the computer') && st.includes('Wood Man &lt;b&gt;too strong'), 'stats page shows numbers and notes, safely escaped'); await shot(M, '7-stats');
const dl = await (await fetch(URL_ + 'games.json')).text(); ok(!/"auth"|"names"|"code"|Mia|Ann/.test(dl) && JSON.parse(dl).length == 3, 'the download has every game and no names or logins');
for (const [n, x] of Object.entries({A, B, M})) ok(!x.errs.filter(e => !/WebSocket/.test(e)).length, `no page errors for ${n} ${x.errs.filter(e => !/WebSocket/.test(e))}`);
await browser.close(); await stop();
console.log(fails ? `${fails} FAILED` : 'All good'); process.exit(fails ? 1 : 0);
