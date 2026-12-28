'use strict';
// Computer opponent: tries each legal move on a copy of the game (with fresh luck, so it can't peek at
// real rolls) and keeps the one that leaves the board looking best. Good enough to test with, not a master.
const E = require('./engine');
const {CARD, MECH} = E;

const power = id => MECH[id].off.dmg.reduce((a, b) => a + b, 0);
const strength = id => CARD[id].hp / 4 + power(id) + (3 - CARD[id].offensive.cost) * 8;
const threat = (s, id) => power(id) * (s.r[id].power >= CARD[id].offensive.cost ? 1 : .5) * (E.canAttack(s, id) ? 1 : .35);

function side(s, p) {
  const pl = s.players[p];
  let v = pl.trophies.length * 90 + pl.hand * 3 + pl.fx.length * 8;
  for (const id of E.act(s, p)) {
    const r = s.r[id];
    v += r.hp * .5 + (r.hp <= 30 ? -8 : 0) + strength(id) * .15 + threat(s, id) * .35;
    v += Math.min(r.power, Math.max(CARD[id].offensive.cost, CARD[id].defensive.cost)) * 7;
    for (const f of E.fx(s, id, 'name')) {
      v += (f.reduce || 0) * .4 + (f.react || 0) * .5 + (f.dodge ? 15 : 0) + (f.deflect ? 14 : 0) + (f.braced && r.hp <= 50 ? 14 : 0) + (f.dmgUp || 0) * .6 + (f.x2 ? 10 : 0) + (f.half ? 9 : 0) + (f.absorb ? 15 : 0) + (f.shield ? 8 : 0);
      v -= (f.noDef ? 3 : 0) + (f.motion ? 7 : 0) + (f.poison || 0) * 1.2 + (f.cap ? 10 : 0) + (f.slick ? 9 : 0) + (f.needle ? 4 : 0) + (f.star ? 3 : 0) + (f.noPassive ? 3 : 0);
    }
    if (r.placed) v += 5 + (id == 'crystal-man' ? 0 : id == 'ice-man' ? 6 : MECH[id].place == 'ally' ? threat(s, r.placed) * .1 : id == 'flash-man' ? threat(s, r.placed) * .2 : 2);
  }
  for (const id of pl.bench) v += s.r[id].hp * .45 + Math.min(s.r[id].power, 2) * 3;
  return v;
}
const value = (s, p) => s.phase == 'over' ? (s.winner == p ? 1e5 : s.winner == null ? 0 : -1e5) : side(s, p) - side(s, 1 - p);

function choose(s, p, rand = Math.random) {
  const legal = E.legalActions(s, p), pick = a => a[Math.floor(rand() * a.length)];
  if (legal.length < 2) return legal[0];
  const {events, ...rest} = s, json = JSON.stringify(rest);
  const now = value(s, p);
  const after = (a, n = 1) => { // average result of a move, over n different lucks
    let t = 0;
    for (let i = 0; i < n; i++) { const c = JSON.parse(json); c.events = []; c.quiet = true; c.rng = Math.floor(rand() * 2 ** 31); E.apply(c, p, a); t += value(c, p) }
    return t / n - now;
  };
  const best = (list, n) => list.map(a => ({a, v: after(a, n) + rand() * .5})).sort((x, y) => y.v - x.v)[0];

  if (s.phase == 'draft') return pick(legal); // random teams make the balance numbers fairer
  if (s.phase == 'lineup') return {type: 'lineup', robots: legal.map(a => a.robots).sort((x, y) => y.reduce((n, r) => n + strength(r), 0) - x.reduce((n, r) => n + strength(r), 0))[0]};
  if (s.pending.length && s.pending[0].type == 'pull') return legal.map(a => ({a, v: strength(a.robot) + s.r[a.robot].power * 8})).sort((x, y) => x.v - y.v)[0].a;
  if (s.pending.length) return legal.map(a => ({a, v: strength(a.robot) + s.r[a.robot]?.hp / 2 || strength(a.robot)})).sort((x, y) => y.v - x.v)[0].a;
  if (s.phase == 'draw') return {type: !s.players[p].hand || (s.players[p].hand < 7 && E.act(s, p).includes('time-man') && E.passiveOn(s, 'time-man')) ? 'draw' : 'skipDraw'}; // the roll only pays off with an empty hand

  const setup = legal.filter(a => ['power', 'switch', 'place'].includes(a.type));
  if (setup.length) { const b = best(setup); if (b.v > 1) return b.a }
  const noisy = a => MECH[a.ability].off.coins || MECH[a.ability].off.roll || a.option == 'gamble' ? 6 : 3;
  const canEnd = legal.some(a => a.type == 'end'), end = canEnd ? after({type: 'end'}, 2) : 0;
  const hits = legal.filter(a => a.type == 'attack').map(a => ({a, v: after(a, noisy(a)) - end})).sort((x, y) => y.v - x.v);
  const bestHit = not => { const h = hits.find(h => h.a.robot != not); return h && h.v > 0 ? h.v : 0 };
  const guards = legal.filter(a => a.type == 'defend' || a.type == 'defy').map(a => ({a, v: after(a, a.type == 'defy' || MECH[a.robot].def.flips || MECH[a.robot].def.steal ? 6 : 1) + bestHit(a.robot)})).sort((x, y) => y.v - x.v);
  if (guards[0] && guards[0].v > bestHit() + 1) return guards[0].a;
  return hits[0] && (hits[0].v > 0 || !canEnd) ? hits[0].a : {type: 'end'};
}
module.exports = {choose};
