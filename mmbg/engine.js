'use strict';
// MMBG rules engine: pure game logic, no networking. State is plain JSON; the same seed and actions
// always replay to the same game. legalActions() is the single source of truth for what a player may
// do; apply() refuses anything not in it. view() is the only thing a player may be sent.
const ROBOTS = require('./data/robots.json'), MECH = require('./mechanics');
const CARD = Object.fromEntries(ROBOTS.map(r => [r.id, r]));
const RULES = '0.1'; // bump whenever a rule, robot number or DEFAULTS changes, so stats never mix versions
const DEFAULTS = {trophies: 8, handSize: 7, deckSize: 40, powerPerTurn: 2, powerMax: 2, weakness: 10, firstTurnAttack: true, maxTurns: 200};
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
const grounded = (s, id) => !!placer(s, id, 'spark-man');
// statuses in effect: a Grounded robot ignores its debuffs
const fx = (s, id, k) => s.r[id].fx.filter(f => f[k] && !(f.debuff && grounded(s, id)));
const sum = (s, id, k) => fx(s, id, k).reduce((n, f) => n + f[k], 0);
const passiveOn = (s, id) => !!s.r[id] && isActive(s, id) && !fx(s, id, 'noPassive').length;
const pas = (s, id, k) => (passiveOn(s, id) && MECH[id].pas && MECH[id].pas[k]) || 0;
// is robot `by`'s placed passive working on `id`?
function placer(s, id, by) {
  if (!s.r[by] || s.r[by].placed != id || !passiveOn(s, by)) return false;
  return MECH[by].place == 'ally' || !grounded(s, id);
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
  if (s.phase == 'main') {
    if (pl.hand && u.power < c.powerPerTurn)
      for (const robot of [...mine, ...pl.bench]) if (s.r[robot].power < c.powerMax && !fx(s, robot, 'noPower').length) out.push({type: 'power', robot});
    if (!u.switched) for (const robot of mine) for (const to of pl.bench) {
      out.push({type: 'switch', robot, to});
      if (robot != 'dive-man' && s.r[robot].power && !pas(s, robot, 'freeSwitch') && pl.hand && s.r['dive-man'] && s.r['dive-man'].owner == p && pas(s, 'dive-man', 'jet')) out.push({type: 'switch', robot, to, jet: true});
    }
    for (const robot of mine) if (MECH[robot].place && passiveOn(s, robot) && !u.placed.includes(robot))
      for (const target of MECH[robot].place == 'ally' ? mine : foes)
        if (target != robot && s.r[robot].placed != target && !(MECH[robot].place == 'enemy' && grounded(s, target))) out.push({type: 'place', robot, target});
  }
  if (!u.def) for (const robot of mine) {
    const d = MECH[robot].def, r = s.r[robot];
    if (r.power < CARD[robot].defensive.cost || !canDefend(s, robot)) continue;
    if (d.search && (r.power >= c.powerMax || !(s.deck + s.discard))) continue;
    if (d.cycle && !pl.hand) continue;
    const act1 = t => out.push({type: 'defend', robot, targets: t});
    if (d.to == 'ally') mine.forEach(t => act1([t]));
    else if (d.to == 'others') { const o = mine.filter(x => x != robot); combos(o, Math.min(d.count, o.length)).forEach(t => t.length && act1(t)) }
    else if (d.to == 'enemy') foes.filter(t => !grounded(s, t)).forEach(t => act1([t]));
    else act1([]);
  }
  if (!u.off && (s.turn > 1 || c.firstTurnAttack)) for (const robot of mine) {
    if (u.def == robot || !canAttack(s, robot)) continue;
    for (const ability of abilities(s, robot)) {
      if (s.r[robot].power < CARD[ability].offensive.cost) continue;
      for (const targets of targetSets(MECH[ability].off.dmg, foes)) {
        out.push({type: 'attack', robot, ability, targets});
        if (ability == robot && pas(s, robot, 'acid')) out.push({type: 'attack', robot, ability, targets, option: 'acid'});
        if (ability == robot && pas(s, robot, 'gamble')) out.push({type: 'attack', robot, ability, targets, option: 'gamble'});
      }
    }
  }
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
  if (r.hp == CARD[id].hp) r.fx = r.fx.filter(f => !f.poison);
}
// how: offense | reactive | deflect | recoil | motion | poison | explosion | lastThrow | acid
function hurt(s, id, n, by, how) {
  const r = s.r[id];
  if (n <= 0 || r.hp <= 0) return 0;
  const lost = Math.min(n, r.hp);
  r.hp -= lost;
  if (r.hp <= 0) r.killed = {by, how};
  log(s, 'damage', {p: r.owner, robot: id, by, how, n, lost, hp: r.hp}, `${name(id)} takes ${n} damage${how == 'offense' ? '' : ` (${HOW[how]})`}`);
  return lost;
}
const HOW = {reactive: 'reactive', deflect: 'deflected back', recoil: 'recoil', motion: 'Motion Bomber', poison: 'Poison Pollen', explosion: 'explosion', lastThrow: 'one last Silver Tomahawk', acid: 'acid rain'};
function give(s, id, by, ability, flags) {
  if (flags.debuff && grounded(s, id)) return log(s, 'immune', {robot: id, by}, `${name(id)} is Grounded: ${ability} has no effect`);
  if (flags.poison) for (const r of Object.values(s.r)) r.fx = r.fx.filter(f => !f.poison);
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
  if (placer(s, me, 'skull-man')) plus.crackingSkulls = 10;
  if (sum(s, me, 'dmgUp')) plus.honor = sum(s, me, 'dmgUp');
  if (placer(s, t, 'drill-man')) plus.penetrate = 10;
  if (CARD[t].weakTo && CARD[t].weakTo == CARD[me].type) plus.weakness = s.config.weakness;
  const x2 = fx(s, me, 'x2').length ? 2 : 1;
  return {total: base * x2 + Object.values(plus).reduce((a, b) => a + b, 0), plus, x2};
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
  if (pas(s, t, 'reduce')) less.passive = pas(s, t, 'reduce');
  if (pas(s, t, 'tough')) less.passive = r.hp >= 160 ? 0 : r.hp >= 40 ? 10 : 20;
  if (sum(s, t, 'reduce')) less.ability = sum(s, t, 'reduce');
  let final = Math.max(0, total - Object.values(less).reduce((a, b) => a + b, 0));
  let result = final ? 'hit' : 'blocked';
  if (final >= r.hp && fx(s, t, 'braced').length) { final = 0; result = 'braced' }
  const extras = [x2 > 1 && 'doubled', ...Object.entries(plus).filter(x => x[1]).map(([k, v]) => `+${v} ${LABEL[k]}`), ...Object.values(less).filter(Boolean).map(v => `-${v} reduced`)].filter(Boolean);
  log(s, 'hit', {...ev, result, total, plus, x2, less, final}, `${name(me)} hits ${name(t)} for ${final}` + (extras.length ? ` (${base}, ${extras.join(', ')})` : '') + (result == 'braced' ? ': Braced stops it' : ''));
  if (hurt(s, t, final, me, 'offense') && r.hp > 0 && pas(s, t, 'fury')) { give(s, t, t, 'Sharp Fury', {x2: 1}) }
  return {result, final};
}
const LABEL = {rage: 'Heated Rage', surf: 'Surf', crackingSkulls: 'Cracking Skulls', honor: 'Honor', penetrate: 'Penetrate', weakness: 'weakness'};

function attack(s, p, {robot: me, ability, targets, option}) {
  const o = MECH[ability].off, e = 1 - p, card = CARD[ability].offensive;
  s.used.off = me;
  log(s, 'offense', {p, robot: me, ability, targets, option, power: s.r[me].power}, `${name(me)} uses ${card.name}${ability != me ? ` (copied from ${name(ability)})` : ''}${option == 'acid' ? ' with Acid Rain' : ''} on ${targets.map(name).join(', ')}`);
  // Reactive damage is set by the board as the attack starts, and happens even if the attack does nothing
  const react = [];
  for (const t of targets) for (const f of fx(s, t, 'react')) react.push([f.react, t, f.name]);
  for (const x of act(s, e)) if (pas(s, x, 'teamReact')) react.push([pas(s, x, 'teamReact'), x, CARD[x].passive.name]);
  for (const f of s.players[e].fx) if (f.react) react.push([f.react, f.by, f.name]);
  const motion = sum(s, me, 'motion');

  if (!o.sure && placer(s, me, 'flash-man') && !coin(s, p, 'Light Flash', me)) log(s, 'fizzle', {p, robot: me, ability}, `${card.name} fails`);
  else {
    let dmg = [...o.dmg], n = 0, discard = o.discard || 0, self = o.self || 0;
    if (option == 'acid') dmg = dmg.map(() => 20);
    if (option == 'gamble') { const h = coin(s, p, 'Recklessness', me); dmg = [h ? 60 : 0]; self = h ? 0 : 50 }
    if (o.coins) { let h = 0; for (let i = 0; i < o.coins; i++) h += coin(s, p, card.name, me); dmg = [dmg[0] * h] }
    if (o.roll) { n = roll(s, p, card.name, me); dmg = [o.roll[n - 1]]; if (n >= o.discardAtRoll) discard++ }
    targets.forEach((t, i) => {
      const h = strike(s, me, ability, t, dmg[i], o.sure);
      if (o.give && (h.result == 'hit' || h.result == 'blocked') && s.r[t].hp > 0) give(s, t, me, card.name, o.give);
      if (o.discardAt && h.final >= o.discardAt) discard++;
    });
    if (self) hurt(s, me, self, me, 'recoil');
    if (option == 'acid') for (const x of act(s, p)) hurt(s, x, 10, me, 'acid');
    if (discard) losePower(s, me, discard, card.name);
  }
  for (const [n, by] of react) hurt(s, me, n, by, 'reactive');
  if (motion) hurt(s, me, motion, fx(s, me, 'motion')[0].by, 'motion');
  for (const t of targets) s.r[t].fx = s.r[t].fx.filter(f => !f.untilHit);
  s.ending = 'attacked'; // abilities go passive, defensive, offensive, so an attack ends the turn
  settle(s);
}
function defend(s, p, {robot: me, targets}) {
  const d = MECH[me].def, card = CARD[me].defensive;
  s.used.def = me; s.phase = 'abilities';
  log(s, 'defense', {p, robot: me, targets, power: s.r[me].power}, `${name(me)} uses ${card.name}${targets.length ? ' on ' + targets.map(name).join(', ') : ''}`);
  const motion = fx(s, me, 'motion')[0];
  if (d.heal) for (const t of d.to == 'self' ? [me] : d.to == 'all' ? act(s, p) : targets) heal(s, t, d.heal, me);
  if (d.give) {
    if (d.to == 'team') s.players[p].fx = s.players[p].fx.filter(f => f.name != card.name).concat({name: card.name, by: me, ends: s.turn + 1, ...d.give});
    else for (const t of targets.length ? targets : [me]) give(s, t, me, card.name, d.give);
  }
  if (d.search && takeCard(s)) { s.r[me].power++; log(s, 'power', {p, robot: me, source: card.name}, `${name(me)} finds a power card in the deck`) }
  if (d.cycle) { s.players[p].hand--; s.discard++; if (takeCard(s)) s.players[p].hand++ }
  if (d.discard) losePower(s, me, d.discard, card.name);
  if (motion) hurt(s, me, motion.motion, motion.by, 'motion');
  settle(s);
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
  const explode = pas(s, id, 'explode'), last = pas(s, id, 'lastThrow'), honor = pas(s, id, 'honor');
  s.discard += r.power; r.power = 0;
  leaveLine(s, id);
  s.players[p].active[slot] = null; s.players[e].trophies.push(id);
  log(s, 'defeat', {p, robot: id, by: k.by, how: k.how}, `${name(id)} is defeated! ${s.names[e]} has ${s.players[e].trophies.length} of ${s.config.trophies} trophies`);
  if (explode) for (const x of act(s, e)) hurt(s, x, explode, id, 'explosion');
  if (last && k.how == 'offense' && isActive(s, k.by)) hurt(s, k.by, last, id, 'lastThrow');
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
      if (q.type == 'honor') q.options = act(s, q.p);
      if (q.type == 'steam') q.options = act(s, q.p).filter(x => x != 'charge-man' && s.r[x].power < s.config.powerMax && !fx(s, x, 'noPower').length);
    }
    if (q.options.length > 1) return;
    if (!q.options.length) s.pending.shift(); else choose(s, q.options[0]);
  }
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
  } else if (q.type == 'honor') give(s, id, q.from, 'Honor', {dmgUp: 20, stays: 1});
  else if (q.type == 'steam' && takeCard(s)) { s.r[id].power++; log(s, 'power', {p: q.p, robot: id, source: 'Steam Power'}, `Steam Power gives ${name(id)} a power card`) }
}
function endOfTurn(s) {
  for (const id of act(s, s.current)) for (const f of fx(s, id, 'poison')) hurt(s, id, f.poison, f.by, 'poison');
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
  s.used = {power: 0, switched: false, placed: [], def: null, off: null};
  log(s, 'turn', {p}, `Turn ${s.turn}: ${s.names[p]}`);
  for (const id of act(s, p)) {
    if (pas(s, id, 'regen')) heal(s, id, pas(s, id, 'regen'), id);
    if (pas(s, id, 'immolate') && roll(s, p, 'Immolation', id) >= 5 && s.players[1 - p].hand) { s.players[1 - p].hand--; s.discard++; log(s, 'burn', {p: 1 - p, robot: id}, `${s.names[1 - p]} discards a card`) }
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
      if (n <= 3) { if (pl.hand) { pl.hand--; s.discard++; got = -1 } }
      else if (pl.hand < s.config.handSize && takeCard(s)) { pl.hand++; got = 1 }
      log(s, 'draw', {p, n, got, hand: pl.hand}, `${s.names[p]} ${got > 0 ? 'draws a card' : got < 0 ? 'discards a card' : 'gets nothing'}`);
      s.phase = 'main'; break;
    }
    case 'skipDraw': s.phase = 'main'; break;
    case 'power':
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
  for (const [id, r] of Object.entries(s.r)) robots[id] = {hp: r.hp, power: r.power, fx: [...r.fx.map(f => ({name: f.name, debuff: !!f.debuff, off: !!f.debuff && grounded(s, id)})), ...(placed[id] || [])]};
  const side = i => { const x = s.players[i]; return {name: s.names[i], hand: x.hand, trophies: x.trophies, ready: x.ready, fx: x.fx.map(f => ({name: f.name})),
    ...(hideLineup && i != p ? {active: [null, null, null], bench: [...x.bench, ...x.active.filter(Boolean)].sort()} : {active: x.active, bench: x.bench})} };
  return {phase: s.phase, turn: s.turn, me: p, current: s.current, first: s.first, waiting: waitingOn(s), winner: s.winner, reason: s.reason, goal: s.config.trophies,
    you: side(p), foe: side(1 - p), robots, pool: s.phase == 'draft' ? s.pool : s.pool.length, deck: s.deck, discard: s.discard, used: s.used,
    choice: q ? {type: q.type, mine: q.p == p} : null, legal: legalActions(s, p),
    log: s.events.slice(-120).filter(e => e.type != 'endTurn' && !(e.type == 'damage' && e.how == 'offense')).map(({i, turn, type, text}) => ({i, turn, type, text}))};
}

module.exports = {createGame, apply, legalActions, waitingOn, view, passiveOn, placer, fx, act, abilities, canAttack, canDefend, CARD, MECH, ROBOTS, PLAYABLE, RULES, DEFAULTS};
