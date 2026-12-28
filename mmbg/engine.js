'use strict';
// MMBG rules engine: pure game logic, no networking. State is plain JSON; the same seed and actions
// always replay to the same game. legalActions() is the single source of truth for what a player may
// do; apply() refuses anything not in it. view() is the only thing a player may be sent.
const ROBOTS = require('./data/robots.json'), MECH = require('./mechanics');
const CARD = Object.fromEntries(ROBOTS.map(r => [r.id, r]));
const RULES = '0.2'; // bump whenever a rule, robot number or DEFAULTS changes, so stats never mix versions
const DEFAULTS = {trophies: 3, handSize: 7, deckSize: 40, powerPerTurn: 2, powerMax: 2, weakness: 10, firstTurnAttack: true, maxTurns: 200};
const PLAYABLE = ROBOTS.filter(r => r.playable).map(r => r.id);
const name = id => CARD[id].name;

// ---------- chance: seeded; s.forced (tests only) is a list of 0..1 values used first ----------
function rnd(s) {
  if (s.forced && s.forced.length) return s.forced.shift();
  s.rng = (s.rng + 0x6D2B79F5) | 0;
  let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function shuffle(s, a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd(s) * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
function coin(s, p, why, robot) { const heads = rnd(s) < .5; log(s, 'coin', {p, robot, why, heads}, `Coin for ${why}: ${heads ? 'heads' : 'tails'}`); return heads }
function roll(s, p, why, robot) { const n = 1 + Math.floor(rnd(s) * 6); log(s, 'roll', {p, robot, why, n}, `${s.names[p]} rolls ${n} for ${why}`); return n }

// Every event has structured fields (for balance stats) and a sentence (for the players).
function log(s, type, data, text) { if (!s.quiet) s.events.push({i: s.events.length, turn: s.turn, type, ...data, text}) }

// ---------- setup ----------
function createGame({seed = 1, config = {}, names = ['Player 1', 'Player 2'], robots = PLAYABLE} = {}) {
  const c = {...DEFAULTS, ...config};
  const s = {rules: RULES, seed, rng: seed | 0, config: c, names, phase: 'draft', turn: 0, current: 0, first: 0, winner: null, reason: null,
    players: [0, 1].map(() => ({hand: 0, active: [null, null, null], bench: [], trophies: [], fx: [], ready: false})),
    pool: [...robots], deck: c.deckSize, discard: 0, r: {}, pending: [], used: null, ending: null, events: []};
  let a, b;
  do { a = roll(s, 0, 'the first pick'); b = roll(s, 1, 'the first pick') } while (a == b);
  s.picker = a > b ? 0 : 1;
  s.first = 1 - s.picker; // whoever drafts second starts the battle
  log(s, 'setup', {picker: s.picker, first: s.first, config: c}, `${names[s.picker]} picks the first robot; ${names[s.first]} will take the first turn`);
  return s;
}
function own(s, p, id) { s.r[id] = {id, owner: p, hp: CARD[id].hp, power: 0, fx: [], placed: null}; s.players[p].bench.push(id) }

// ---------- questions about the board ----------
const act = (s, p) => s.players[p].active.filter(Boolean);
const isActive = (s, id) => s.players[s.r[id].owner].active.includes(id);
// Stone Man, and whoever is Grounded, ignore debuffs
const immune = (s, id) => (id == 'stone-man' && isActive(s, id)) || !!placer(s, id, 'spark-man');
// statuses in effect
const fx = (s, id, k) => s.r[id].fx.filter(f => f[k] && !(f.debuff && immune(s, id)));
const sum = (s, id, k) => fx(s, id, k).reduce((n, f) => n + f[k], 0);
const passiveOn = (s, id) => !!s.r[id] && isActive(s, id) && !fx(s, id, 'noPassive').length;
const pas = (s, id, k) => (passiveOn(s, id) && MECH[id].pas && MECH[id].pas[k]) || 0;
// is robot `by`'s placed passive working on `id`?
function placer(s, id, by) {
  if (!s.r[by] || s.r[by].placed != id || !passiveOn(s, by)) return false;
  return MECH[by].place != 'enemy' || !immune(s, id);
}
const abilities = (s, id) => pas(s, id, 'copy') ? [id, ...s.players[s.r[id].owner].trophies] : [id];
const canAttack = (s, id) => !fx(s, id, 'noOff').length && !placer(s, id, 'crystal-man');
const canDefend = (s, id) => !fx(s, id, 'noDef').length && !placer(s, id, 'metal-man');

const combos = (a, k) => k == 0 ? [[]] : a.flatMap((x, i) => combos(a.slice(i + 1), k - 1).map(c => [x, ...c]));
function targetSets(dmg, foes) {
  const k = Math.min(dmg.length, foes.length);
  if (!k) return [];
  if (dmg.length < 2 || dmg[0] == dmg[1]) return combos(foes, k);
  return foes.flatMap(m => combos(foes.filter(x => x != m), k - 1).map(c => [m, ...c])); // main target first
}

// who has to act now (both players, while choosing line-ups)
function waitingOn(s) {
  if (s.phase == 'over') return [];
  if (s.phase == 'draft') return [s.picker];
  if (s.phase == 'lineup') return [0, 1].filter(p => !s.players[p].ready);
  return [s.pending.length ? s.pending[0].p : s.current];
}

// one defense and one attack a turn; with Napalm Man active, one of the two kinds may be used twice
const command = (s, p) => act(s, p).some(id => pas(s, id, 'command'));
const mayDefend = (s, p) => s.used.nDef < (command(s, p) && s.used.nOff < 2 ? 2 : 1);
const mayAttack = (s, p) => s.used.nOff < (command(s, p) && s.used.nDef < 2 ? 2 : 1) && (s.turn > 1 || s.config.firstTurnAttack);
// a Starstruck robot can't aim at Star Man
const aim = (s, robot, list) => fx(s, robot, 'star').length ? list.filter(t => !(t == 'star-man' && passiveOn(s, t))) : list;
function attacksBy(s, robot) {
  const out = [];
  if (s.used.acted.includes(robot) || !canAttack(s, robot)) return out;
  for (const ability of abilities(s, robot)) {
    const o = MECH[ability].off;
    if (s.r[robot].power < CARD[ability].offensive.cost || (o.needsSelf && !fx(s, robot, o.needsSelf).length)) continue;
    const foes = aim(s, robot, act(s, 1 - s.current)).filter(t => !o.needs || fx(s, t, o.needs).length);
    for (const targets of targetSets(o.dmg, foes)) {
      out.push({type: 'attack', robot, ability, targets});
      if (ability == robot && pas(s, robot, 'acid')) out.push({type: 'attack', robot, ability, targets, option: 'acid'});
      if (ability == robot && pas(s, robot, 'gamble')) out.push({type: 'attack', robot, ability, targets, option: 'gamble'});
    }
  }
  return out;
}
const attacks = (s, p) => mayAttack(s, p) ? act(s, p).filter(id => !pas(s, id, 'defy')).flatMap(id => attacksBy(s, id)) : [];
const canShield = (s, p, id) => mayDefend(s, p) && canDefend(s, id) && s.r[id].power >= CARD[id].defensive.cost;

function legalActions(s, p) {
  if (!waitingOn(s).includes(p)) return [];
  const pl = s.players[p], c = s.config, e = 1 - p, out = [];
  if (s.phase == 'draft') return s.pool.map(robot => ({type: 'draft', robot}));
  if (s.phase == 'lineup') return combos(pl.bench, 3).map(robots => ({type: 'lineup', robots}));
  if (s.pending.length) {
    const q = s.pending[0];
    return q.options.map(robot => ({type: q.type, robot}));
  }
  if (s.phase == 'draw') return [{type: 'draw'}, {type: 'skipDraw'}];
  const mine = act(s, p), foes = act(s, e), u = s.used;
  if (u.forced) return attacksBy(s, u.forced); // Proto Man rolled a 6
  if (s.phase == 'main') {
    if (pl.hand && u.power < c.powerPerTurn)
      for (const robot of [...mine, ...pl.bench]) if (s.r[robot].power < c.powerMax && !fx(s, robot, 'noPower').length) out.push({type: 'power', robot});
    if (!u.switched) for (const robot of mine) for (const to of pl.bench) {
      out.push({type: 'switch', robot, to});
      if (robot != 'dive-man' && s.r[robot].power && !pas(s, robot, 'freeSwitch') && pl.hand && s.r['dive-man'] && s.r['dive-man'].owner == p && pas(s, 'dive-man', 'jet')) out.push({type: 'switch', robot, to, jet: true});
    }
    for (const robot of mine) if (MECH[robot].place && passiveOn(s, robot) && !u.placed.includes(robot))
      for (const target of MECH[robot].place == 'enemy' ? foes : mine)
        if ((target != robot || MECH[robot].place == 'team') && s.r[robot].placed != target && !(MECH[robot].place == 'enemy' && immune(s, target))) out.push({type: 'place', robot, target});
  }
  for (const robot of mine) if (pas(s, robot, 'defy') && !u.defied && s.phase != 'more' && !u.acted.includes(robot)
    && (canShield(s, p, robot) || (mayAttack(s, p) && attacksBy(s, robot).length))) out.push({type: 'defy', robot});
  if (mayDefend(s, p) && s.phase != 'more') for (const robot of mine) {
    if (u.acted.includes(robot) || pas(s, robot, 'defy')) continue;
    const d = MECH[robot].def, r = s.r[robot];
    if (r.power < CARD[robot].defensive.cost || !canDefend(s, robot)) continue;
    if (d.search && (r.power >= c.powerMax || !(s.deck + s.discard))) continue;
    if (d.cycle && !pl.hand) continue;
    if (d.steal && r.power >= c.powerMax) continue;
    const act1 = t => out.push({type: 'defend', robot, targets: t});
    if (d.to == 'ally') mine.forEach(t => act1([t]));
    else if (d.to == 'others') { const o = mine.filter(x => x != robot); combos(o, Math.min(d.count, o.length)).forEach(t => t.length && act1(t)) }
    else if (d.to == 'otherAlly') mine.filter(x => x != robot).forEach(t => act1([t]));
    else if (d.to == 'bench') pl.bench.forEach(t => act1([t]));
    else if (d.to == 'foeBench') aim(s, robot, s.players[e].bench).forEach(t => act1([t]));
    else if (d.to == 'enemy') aim(s, robot, foes).filter(t => d.steal ? s.r[t].power : !immune(s, t)).forEach(t => act1([t]));
    else act1([]);
  }
  out.push(...attacks(s, p));
  out.push({type: 'end'});
  return out;
}

// ---------- changing the board ----------
function takeCard(s) { // off the deck, reshuffling the discard pile when it runs out
  if (!s.deck) { if (!s.discard) return false; s.deck = s.discard; s.discard = 0; log(s, 'reshuffle', {}, 'The discard pile is shuffled into a new deck') }
  s.deck--; return true;
}
function losePower(s, id, n, why) {
  const r = s.r[id], k = Math.min(n, r.power);
  if (k) { r.power -= k; s.discard += k; log(s, 'powerLost', {p: r.owner, robot: id, n: k, why}, `${name(id)} loses ${k} power (${why})`) }
}
function heal(s, id, n, by) {
  const r = s.r[id], got = Math.min(n, CARD[id].hp - r.hp);
  if (got <= 0) return;
  r.hp += got;
  log(s, 'heal', {p: r.owner, robot: id, by, n: got, hp: r.hp}, `${name(id)} heals ${got}`);
  if (r.hp == CARD[id].hp) r.fx = r.fx.filter(f => !f.cure);
}
// how: offense | reactive | deflect | recoil | motion | poison | curse | slick | counter | explosion | lastThrow | acid
function hurt(s, id, n, by, how) {
  const r = s.r[id];
  if (n <= 0 || r.hp <= 0) return 0;
  const lost = Math.min(n, r.hp);
  r.hp -= lost;
  if (r.hp <= 0) r.killed = {by, how};
  log(s, 'damage', {p: r.owner, robot: id, by, how, n, lost, hp: r.hp}, `${name(id)} takes ${n} damage${how == 'offense' ? '' : ` (${HOW[how]})`}`);
  return lost;
}
const HOW = {reactive: 'reactive', deflect: 'deflected back', recoil: 'recoil', motion: 'set off a bomb', poison: 'Poison Pollen', curse: 'Curse of the Pharaoh', slick: 'slipped on Oil Slick', counter: 'Counter', explosion: 'explosion', lastThrow: 'one last Silver Tomahawk', acid: 'acid rain'};
function give(s, id, by, ability, flags) {
  if (flags.debuff && immune(s, id)) return log(s, 'immune', {robot: id, by}, `${name(id)} is immune: ${ability} has no effect`);
  if (flags.unique) for (const r of Object.values(s.r)) r.fx = r.fx.filter(f => f.name != ability);
  const f = {name: ability, by, ends: flags.stays ? null : s.turn + 1, ...flags};
  s.r[id].fx = s.r[id].fx.filter(x => x.name != ability).concat(f);
  log(s, 'status', {p: s.r[id].owner, robot: id, by, status: ability}, `${name(id)} has ${ability}`);
}
function leaveLine(s, id) { // statuses and placed passives end when a robot leaves the active line
  s.r[id].fx = []; s.r[id].placed = null;
  for (const r of Object.values(s.r)) if (r.placed == id) r.placed = null;
}

// ---------- attacking ----------
function hitDamage(s, me, ability, t, base) { // printed damage -> doubling -> bonuses
  const plus = {};
  if (ability == me && pas(s, me, 'rage')) plus.rage = CARD[me].hp - s.r[me].hp;
  if (ability == 'wave-man' && placer(s, t, 'wave-man')) plus.surf = 10;
  if (ability == me && pas(s, me, 'needle') && fx(s, t, 'needle').length) plus.needle = pas(s, me, 'needle');
  if (ability == me && pas(s, me, 'snowball')) plus.snowball = CARD[t].hp - s.r[t].hp;
  if (placer(s, me, 'oil-man')) plus.wellOiled = 10;
  if (placer(s, me, 'skull-man')) plus.crackingSkulls = 10;
  if (sum(s, me, 'dmgUp')) plus.honor = sum(s, me, 'dmgUp');
  if (placer(s, t, 'drill-man')) plus.penetrate = 10;
  if (CARD[t].weakTo && CARD[t].weakTo == CARD[me].type) plus.weakness = s.config.weakness;
  const x2 = fx(s, me, 'x2').length ? 2 : 1;
  const full = base * x2 + Object.values(plus).reduce((a, b) => a + b, 0), slow = fx(s, me, 'cap')[0];
  return {total: slow ? Math.min(full, slow.cap) : full, plus, x2};
}
function strike(s, me, ability, t, base, sure) {
  const r = s.r[t], p = r.owner, ev = {p: s.r[me].owner, robot: me, ability, target: t, base};
  const miss = (result, text) => { log(s, 'hit', {...ev, result, total: 0, final: 0}, text); return {result, final: 0} };
  if (base <= 0) return miss('zero', `${name(t)} takes no damage`);
  if (!sure) {
    if (fx(s, t, 'dodge').length) return miss('dodged', `${name(t)} avoids the attack`);
    if (pas(s, t, 'evade') && !coin(s, 1 - p, 'Extremespeed', t)) return miss('dodged', `${name(t)} is too fast: the attack misses`);
  }
  const {total, plus, x2} = hitDamage(s, me, ability, t, base);
  if (!sure && fx(s, t, 'deflect').length && !coin(s, 1 - p, fx(s, t, 'deflect')[0].name, t)) {
    log(s, 'hit', {...ev, result: 'deflected', total, plus, x2, final: 0}, `${name(t)} sends the attack back`);
    hurt(s, me, total, t, 'deflect');
    return {result: 'deflected', final: 0};
  }
  if (total < pas(s, t, 'threshold')) return miss('threshold', `${name(t)}'s Hardwood ignores ${total} damage`);
  const less = {};
  if (fx(s, t, 'half').length) less.halved = total / 2;
  if (!sure && pas(s, t, 'halfRoll') && roll(s, 1 - p, 'Evasion', t) <= 4) less.halved = total / 2;
  if (pas(s, t, 'reduce')) less.passive = pas(s, t, 'reduce');
  if (pas(s, t, 'tough')) less.passive = r.hp >= 160 ? 0 : r.hp >= 40 ? 10 : 20;
  if (sum(s, t, 'reduce')) less.ability = sum(s, t, 'reduce');
  let final = Math.max(0, total - Object.values(less).reduce((a, b) => a + b, 0));
  let result = final ? 'hit' : 'blocked';
  if (final >= r.hp && fx(s, t, 'braced').length) { final = 0; result = 'braced' }
  if (final && fx(s, t, 'absorb').length) {
    log(s, 'hit', {...ev, result: 'absorbed', total, plus, x2, less, final: 0}, `${name(t)}'s blessing turns ${final} damage into healing`);
    heal(s, t, final, fx(s, t, 'absorb')[0].by);
    return {result: 'absorbed', final: 0};
  }
  if (!sure && final >= r.hp && result == 'hit' && pas(s, t, 'lastLight') && !coin(s, 1 - p, 'Light at the End', t)) { final = 0; result = 'lastLight' }
  const extras = [x2 > 1 && 'doubled', ...Object.entries(plus).filter(x => x[1]).map(([k, v]) => `+${v} ${LABEL[k]}`), ...Object.values(less).filter(Boolean).map(v => `-${v} reduced`)].filter(Boolean);
  log(s, 'hit', {...ev, result, total, plus, x2, less, final}, `${name(me)} hits ${name(t)} for ${final}` + (extras.length ? ` (${base}, ${extras.join(', ')})` : '') + (result == 'braced' ? ': Braced stops it' : result == 'lastLight' ? ': Light at the End stops it' : ''));
  if (hurt(s, t, final, me, 'offense') && r.hp > 0 && pas(s, t, 'fury')) { give(s, t, t, 'Sharp Fury', {x2: 1}) }
  return {result, final};
}
const LABEL = {needle: 'Reactive Needle', snowball: 'Snowball Effect', wellOiled: 'Well Oiled', rage: 'Heated Rage', surf: 'Surf', crackingSkulls: 'Cracking Skulls', honor: 'Honor', penetrate: 'Penetrate', weakness: 'weakness'};

function attack(s, p, {robot: me, ability, targets, option}) {
  const o = MECH[ability].off, e = 1 - p, card = CARD[ability].offensive;
  s.used.off = me; s.used.nOff++; s.used.acted.push(me); s.used.forced = null;
  if (o.needsSelf) s.r[me].fx = s.r[me].fx.filter(f => !f[o.needsSelf]);
  log(s, 'offense', {p, robot: me, ability, targets, option, power: s.r[me].power}, `${name(me)} uses ${card.name}${ability != me ? ` (copied from ${name(ability)})` : ''}${option == 'acid' ? ' with Acid Rain' : ''} on ${targets.map(name).join(', ')}`);
  // Reactive damage is set by the board as the attack starts, and happens even if the attack does nothing
  const react = [];
  for (const t of targets) for (const f of fx(s, t, 'react')) react.push([f.react, t, f.name]);
  for (const x of act(s, e)) if (pas(s, x, 'teamReact')) react.push([pas(s, x, 'teamReact'), x, CARD[x].passive.name]);
  for (const f of s.players[e].fx) if (f.react) react.push([f.react, f.by, f.name]);
  const bombs = fx(s, me, 'motion'), marks = s.players[e].fx.filter(f => f.mark), frozen = targets.some(t => placer(s, t, 'ice-man'));
  // coins that can stop the whole attack; Time Stopper is not subject to chance
  const stopped = () => {
    if (o.sure) return false;
    if (placer(s, me, 'flash-man') && !coin(s, p, 'Light Flash', me)) return true;
    const slick = fx(s, me, 'slick')[0];
    if (slick) {
      if (!coin(s, p, 'Oil Slick', me)) { hurt(s, me, 10, slick.by, 'slick'); return true }
      s.r[me].fx = s.r[me].fx.filter(f => f != slick);
    }
    const c = s.players[e].fx.find(f => f.counter);
    if (c) {
      if (!coin(s, p, c.name, me)) { hurt(s, me, c.counter, c.by, 'counter'); return true }
      if (isActive(s, c.by)) hurt(s, c.by, 10, me, 'counter');
    }
    return false;
  };

  if (stopped()) log(s, 'fizzle', {p, robot: me, ability}, `${card.name} fails`);
  else {
    let dmg = [...o.dmg], n = 0, discard = o.discard || 0, self = o.self || 0;
    if (option == 'acid') dmg = dmg.map(() => 20);
    if (option == 'gamble') { const h = coin(s, p, 'Recklessness', me); dmg = [h ? 60 : 0]; self = h ? 0 : 50 }
    if (o.coins) { let h = 0; for (let i = 0; i < o.coins; i++) h += coin(s, p, card.name, me); dmg = [dmg[0] * h] }
    if (o.roll) { n = roll(s, p, card.name, me); dmg = [o.roll[n - 1]]; if (n >= o.discardAtRoll) discard++ }
    targets.forEach((t, i) => {
      const h = strike(s, me, ability, t, dmg[i], o.sure);
      if (o.give && (h.result == 'hit' || h.result == 'blocked') && s.r[t].hp > 0) give(s, t, me, o.giveName || card.name, o.give);
      if (o.discardAt && h.final >= o.discardAt) discard++;
    });
    if (self) hurt(s, me, self, me, 'recoil');
    if (option == 'acid') for (const x of act(s, p)) hurt(s, x, 10, me, 'acid');
    if (discard) losePower(s, me, discard, card.name);
    if (o.lock && !coin(s, p, card.name, me)) give(s, me, me, card.name, {noOff: 1, ends: s.turn + 2}); // not a debuff: Stone Man does it to himself
  }
  for (const [n, by] of react) hurt(s, me, n, by, 'reactive');
  for (const b of bombs) hurt(s, me, b.motion, b.by, 'motion');
  if (s.r[me].hp > 0) {
    for (const f of marks) give(s, me, f.by, f.name, {debuff: 1, stays: 1, cure: 1, needle: 1});
    if (frozen) give(s, me, 'ice-man', 'Ice Cold', {debuff: 1, noOff: 1, noDef: 1, ends: s.turn + 2});
  }
  for (const t of targets) s.r[t].fx = s.r[t].fx.filter(f => !f.untilHit);
  s.ending = 'attacked'; // abilities go passive, defensive, offensive, so an attack ends the turn
  settle(s);
}
function defend(s, p, {robot: me, targets}) {
  const d = MECH[me].def, card = CARD[me].defensive;
  s.used.def = me; s.used.nDef++; s.used.acted.push(me); s.phase = 'abilities';
  log(s, 'defense', {p, robot: me, targets, power: s.r[me].power}, `${name(me)} uses ${card.name}${targets.length ? ' on ' + targets.map(name).join(', ') : ''}`);
  for (const b of fx(s, me, 'motion')) hurt(s, me, b.motion, b.by, 'motion');
  if (s.r[me].hp <= 0) return settle(s); // the bomb got him first
  if (d.flips) {
    let n = 0; while (coin(s, p, card.name, me)) n += d.flips;
    heal(s, me, n, me);
    if (n >= 30) losePower(s, me, 1, card.name);
  }
  if (d.steal && roll(s, p, card.name, me) >= 5) {
    s.r[targets[0]].power--; s.r[me].power++;
    log(s, 'power', {p, robot: me, source: card.name, from: targets[0]}, `${name(me)} takes a power card from ${name(targets[0])}`);
  }
  if (d.escape) swap(s, p, me, targets[0], card.name);
  if (d.pull) s.pending.push({p: 1 - p, type: 'pull', bring: targets[0]});
  if (d.heal) for (const t of d.to == 'self' ? [me] : d.to == 'all' ? act(s, p) : targets) heal(s, t, d.heal, me);
  if (d.give) {
    if (d.to == 'team') s.players[p].fx = s.players[p].fx.filter(f => f.name != card.name).concat({name: card.name, by: me, ends: s.turn + 1, ...d.give});
    else for (const t of targets.length ? targets : [me]) give(s, t, me, card.name, d.give);
  }
  if (d.search && takeCard(s)) { s.r[me].power++; log(s, 'power', {p, robot: me, source: card.name}, `${name(me)} finds a power card in the deck`) }
  if (d.cycle) { s.players[p].hand--; s.discard++; if (takeCard(s)) s.players[p].hand++ }
  if (d.discard) losePower(s, me, d.discard, card.name);
  settle(s);
}
function swap(s, p, out, to, why) { // power cards and damage stay on both; statuses end
  const pl = s.players[p];
  leaveLine(s, out);
  pl.active[pl.active.indexOf(out)] = to; pl.bench[pl.bench.indexOf(to)] = out;
  log(s, 'switch', {p, robot: out, to, why, hp: s.r[out].hp}, `${why}: ${name(to)} replaces ${name(out)}`);
}
function defy(s, p, me) { // Proto Man: 1-5 Proto Shield, 6 Proto Shot
  s.used.defied = true; s.phase = 'abilities';
  if (roll(s, p, 'Defiance', me) < 6) {
    if (canShield(s, p, me)) return defend(s, p, {robot: me, targets: []});
  } else if (mayAttack(s, p) && attacksBy(s, me).length) { s.used.forced = me; return }
  log(s, 'defied', {p, robot: me}, `${name(me)} can't do that right now`);
}

// ---------- defeats, replacements and turn changes ----------
function settle(s) {
  const honors = [];
  for (let again = true; again;) {
    again = false;
    for (const p of [1 - s.current, s.current]) for (const id of act(s, p)) if (s.r[id].hp <= 0) { again = true; defeat(s, id, honors) }
  }
  s.pending.push(...honors);
  const won = [s.current, 1 - s.current].find(p => s.players[p].trophies.length >= s.config.trophies);
  if (won != null) return finish(s, won, 'trophies');
  proceed(s);
}
function defeat(s, id, honors) {
  const r = s.r[id], p = r.owner, e = 1 - p, k = r.killed, slot = s.players[p].active.indexOf(id);
  const explode = pas(s, id, 'explode'), last = pas(s, id, 'lastThrow'), honor = pas(s, id, 'honor'), curse = pas(s, id, 'curse');
  s.discard += r.power; r.power = 0;
  leaveLine(s, id);
  s.players[p].active[slot] = null; s.players[e].trophies.push(id);
  log(s, 'defeat', {p, robot: id, by: k.by, how: k.how}, `${name(id)} is defeated! ${s.names[e]} has ${s.players[e].trophies.length} of ${s.config.trophies} trophies`);
  if (explode) for (const x of act(s, e)) hurt(s, x, explode, id, 'explosion');
  if (last && k.how == 'offense' && isActive(s, k.by)) hurt(s, k.by, last, id, 'lastThrow');
  if (curse && k.how == 'offense' && isActive(s, k.by) && s.r[k.by].hp > 0) give(s, k.by, id, CARD[id].passive.name, {debuff: 1, stays: 1, poison: curse, how: 'curse'});
  if (honor) honors.push({p, type: 'honor', from: id});
  s.pending.push({p, type: 'replace', slot});
}
// Work through queued choices; stop when a player really has one to make, then finish the turn if it is ending
function proceed(s) {
  while (s.pending.length) {
    const q = s.pending[0], pl = s.players[q.p];
    if (!q.options) {
      if (q.type == 'replace') q.options = [...pl.bench];
      if (q.type == 'recruit') q.options = shuffle(s, s.pool).slice(0, 3);
      if (q.type == 'zap') q.options = act(s, 1 - q.p).filter(x => s.r[x].power);
      if (q.type == 'pull') q.options = act(s, q.p);
      if (q.type == 'honor') q.options = act(s, q.p);
      if (q.type == 'steam') q.options = act(s, q.p).filter(x => x != 'charge-man' && s.r[x].power < s.config.powerMax && !fx(s, x, 'noPower').length);
    }
    if (q.options.length > 1) return;
    if (!q.options.length) s.pending.shift(); else choose(s, q.options[0]);
  }
  if (s.ending == 'attacked' && attacks(s, s.current).length) { s.ending = null; s.phase = 'more'; return } // Napalm Man's second attack
  if (s.ending == 'attacked') { s.ending = 'done'; endOfTurn(s) }
  else if (s.ending == 'done') { s.ending = null; startTurn(s, 1 - s.current) }
}
function choose(s, id) {
  const q = s.pending.shift(), pl = s.players[q.p];
  if (q.type == 'replace') {
    pl.bench.splice(pl.bench.indexOf(id), 1); pl.active[q.slot] = id;
    log(s, 'replace', {p: q.p, robot: id}, `${name(id)} joins ${s.names[q.p]}'s active line`);
    s.pending.unshift({p: q.p, type: 'recruit'});
  } else if (q.type == 'recruit') {
    s.pool.splice(s.pool.indexOf(id), 1); own(s, q.p, id);
    log(s, 'recruit', {p: q.p, robot: id, offered: q.options}, `${s.names[q.p]} adds ${name(id)} to the bench`);
  } else if (q.type == 'zap') losePower(s, id, 1, 'Negative Field');
  else if (q.type == 'pull') swap(s, q.p, id, q.bring, 'Magnetized Pull');
  else if (q.type == 'honor') give(s, id, q.from, 'Honor', {dmgUp: 20, stays: 1});
  else if (q.type == 'steam' && takeCard(s)) { s.r[id].power++; log(s, 'power', {p: q.p, robot: id, source: 'Steam Power'}, `Steam Power gives ${name(id)} a power card`) }
}
function endOfTurn(s) {
  for (const id of act(s, s.current)) for (const f of fx(s, id, 'poison')) hurt(s, id, f.poison, f.by, f.how || 'poison');
  for (const r of Object.values(s.r)) r.fx = r.fx.filter(f => f.ends == null || f.ends > s.turn);
  for (const pl of s.players) pl.fx = pl.fx.filter(f => f.ends > s.turn);
  const pl = s.players;
  log(s, 'endTurn', {p: s.current, hands: pl.map(x => x.hand), trophies: pl.map(x => x.trophies.length), used: s.used,
    board: pl.map(x => x.active.filter(Boolean).map(id => ({id, hp: s.r[id].hp, power: s.r[id].power})))}, `${s.names[s.current]}'s turn ends`);
  settle(s);
}
function startTurn(s, p) {
  if (s.turn >= s.config.maxTurns) return finish(s, null, 'turn limit');
  s.turn++; s.current = p; s.phase = 'draw'; s.ending = null;
  s.used = {power: 0, switched: false, placed: [], def: null, off: null, nDef: 0, nOff: 0, acted: [], defied: false, forced: null};
  log(s, 'turn', {p}, `Turn ${s.turn}: ${s.names[p]}`);
  for (const id of act(s, p)) {
    if (pas(s, id, 'regen')) heal(s, id, pas(s, id, 'regen'), id);
    if (pas(s, id, 'immolate') && roll(s, p, 'Immolation', id) >= 5 && s.players[1 - p].hand) { s.players[1 - p].hand--; s.discard++; log(s, 'burn', {p: 1 - p, robot: id}, `${s.names[1 - p]} discards a card`) }
    if (pas(s, id, 'zap') && act(s, 1 - p).some(x => s.r[x].power) && roll(s, p, 'Negative Field', id) == 6) s.pending.push({p, type: 'zap'});
    if (pas(s, id, 'vacuum') && s.discard && s.players[p].hand < s.config.handSize && roll(s, p, 'Vacuum', id) >= 5) { s.discard--; s.players[p].hand++; log(s, 'vacuum', {p, robot: id}, `${s.names[p]} takes a power card from the discard pile`) }
    if (MECH[id].pas && MECH[id].pas.shakeOff && (s.r[id].fx.some(f => f.debuff) || act(s, 1 - p).some(x => s.r[x].placed == id)) && coin(s, p, 'Overconfidence', id)) { // works even when passives are switched off
      s.r[id].fx = s.r[id].fx.filter(f => !f.debuff);
      for (const x of act(s, 1 - p)) if (s.r[x].placed == id) s.r[x].placed = null;
      log(s, 'shakeOff', {p, robot: id}, `${name(id)} shakes off every debuff`);
    }
    if (pas(s, id, 'steam') && s.deck + s.discard && coin(s, p, 'Steam Power', id)) s.pending.push({p, type: 'steam'});
  }
  proceed(s);
}
function finish(s, winner, reason) {
  s.phase = 'over'; s.winner = winner; s.reason = reason; s.pending = [];
  log(s, 'over', {winner, reason, trophies: s.players.map(x => x.trophies.length)}, winner == null ? 'The game is a draw' : `${s.names[winner]} wins the game!`);
}

const same = (a, b) => a.type == b.type && a.robot == b.robot && a.to == b.to && !a.jet == !b.jet && a.target == b.target && a.ability == b.ability && a.option == b.option
  && String(a.targets || '') == String(b.targets || '') && String(a.robots || '') == String(b.robots || '');
function apply(s, p, action) {
  if (action && action.type == 'concede' && s.phase != 'over') { log(s, 'concede', {p}, `${s.names[p]} concedes`); finish(s, 1 - p, 'concede'); return s }
  const a = action && legalActions(s, p).find(x => same(x, action));
  if (!a) throw new Error('That move is not allowed right now');
  const pl = s.players[p];
  switch (a.type) {
    case 'draft':
      s.pool.splice(s.pool.indexOf(a.robot), 1); own(s, p, a.robot);
      log(s, 'draft', {p, robot: a.robot}, `${s.names[p]} picks ${name(a.robot)}`);
      s.picker = 1 - p;
      if (s.players[0].bench.length + s.players[1].bench.length == 6) {
        shuffle(s, s.pool);
        for (let i = 0; i < 10; i++) own(s, i % 2, s.pool.pop());
        for (const x of s.players) { x.hand = Math.min(s.config.handSize, s.deck); s.deck -= x.hand }
        s.phase = 'lineup';
        log(s, 'deal', {teams: s.players.map(x => [...x.bench])}, 'Each player is dealt 5 more robots and 7 cards');
      }
      break;
    case 'lineup':
      pl.ready = true; pl.active = [...a.robots]; pl.bench = pl.bench.filter(x => !a.robots.includes(x));
      if (s.players.every(x => x.ready)) {
        s.players.forEach((x, i) => log(s, 'lineup', {p: i, robots: x.active}, `${s.names[i]} starts with ${x.active.map(name).join(', ')}`));
        startTurn(s, s.first);
      }
      break;
    case 'draw': {
      const n = roll(s, p, 'the draw');
      let got = 0;
      if (n <= (act(s, p).some(id => pas(s, id, 'punctual')) ? 1 : 3)) { if (pl.hand) { pl.hand--; s.discard++; got = -1 } }
      else if (pl.hand < s.config.handSize && takeCard(s)) { pl.hand++; got = 1 }
      log(s, 'draw', {p, n, got, hand: pl.hand}, `${s.names[p]} ${got > 0 ? 'draws a card' : got < 0 ? 'discards a card' : 'gets nothing'}`);
      s.phase = 'main'; break;
    }
    case 'skipDraw': s.phase = 'main'; break;
    case 'power':
      if (act(s, 1 - p).some(id => pas(s, id, 'pulse')) && !coin(s, p, 'Magnetic Pulse', a.robot)) { s.used.power++; log(s, 'pulse', {p, robot: a.robot}, `${name(a.robot)} doesn't get the power card`); break }
      pl.hand--; s.r[a.robot].power++; s.used.power++;
      log(s, 'power', {p, robot: a.robot, source: 'hand'}, `${s.names[p]} gives ${name(a.robot)} a power card`); break;
    case 'switch': {
      const free = a.jet || pas(s, a.robot, 'freeSwitch'), i = pl.active.indexOf(a.robot);
      if (a.jet) { pl.hand--; s.discard++ }
      log(s, 'switch', {p, robot: a.robot, to: a.to, jet: !!a.jet, hp: s.r[a.robot].hp}, `${s.names[p]} switches ${name(a.robot)} for ${name(a.to)}${a.jet ? ' with Jet Propulsion' : ''}`);
      if (!free) losePower(s, a.robot, 9, 'switched out');
      leaveLine(s, a.robot);
      pl.active[i] = a.to; pl.bench[pl.bench.indexOf(a.to)] = a.robot; s.used.switched = true; break;
    }
    case 'place':
      s.r[a.robot].placed = a.target; s.used.placed.push(a.robot);
      log(s, 'place', {p, robot: a.robot, target: a.target}, `${name(a.robot)} puts ${CARD[a.robot].passive.name} on ${name(a.target)}`); break;
    case 'defy': defy(s, p, a.robot); break;
    case 'defend': defend(s, p, a); break;
    case 'attack': attack(s, p, a); break;
    case 'end': s.ending = 'done'; endOfTurn(s); break;
    default: choose(s, a.robot); proceed(s); // replace, recruit, honor, steam
  }
  return s;
}

// ---------- what one player may see: never the other hand, deck order, their options, or the seed ----------
function view(s, p) {
  const q = s.pending[0], hideLineup = s.phase == 'lineup';
  const placed = {};
  for (const r of Object.values(s.r)) if (r.placed && placer(s, r.placed, r.id)) (placed[r.placed] ??= []).push({name: CARD[r.id].passive.name, by: r.id, debuff: MECH[r.id].place == 'enemy'});
  const robots = {};
  for (const [id, r] of Object.entries(s.r)) robots[id] = {hp: r.hp, power: r.power, fx: [...r.fx.map(f => ({name: f.name, debuff: !!f.debuff, off: !!f.debuff && immune(s, id)})), ...(placed[id] || [])]};
  const side = i => { const x = s.players[i]; return {name: s.names[i], hand: x.hand, trophies: x.trophies, ready: x.ready, fx: x.fx.map(f => ({name: f.name})),
    ...(hideLineup && i != p ? {active: [null, null, null], bench: [...x.bench, ...x.active.filter(Boolean)].sort()} : {active: x.active, bench: x.bench})} };
  return {phase: s.phase, turn: s.turn, me: p, current: s.current, first: s.first, waiting: waitingOn(s), winner: s.winner, reason: s.reason, goal: s.config.trophies,
    you: side(p), foe: side(1 - p), robots, pool: s.phase == 'draft' ? s.pool : s.pool.length, deck: s.deck, discard: s.discard, used: s.used,
    choice: q ? {type: q.type, mine: q.p == p} : null, legal: legalActions(s, p),
    log: s.events.slice(-120).filter(e => e.type != 'endTurn' && !(e.type == 'damage' && e.how == 'offense')).map(({i, turn, type, text}) => ({i, turn, type, text}))};
}

module.exports = {createGame, apply, legalActions, waitingOn, view, passiveOn, placer, fx, act, abilities, canAttack, canDefend, CARD, MECH, ROBOTS, PLAYABLE, RULES, DEFAULTS};
