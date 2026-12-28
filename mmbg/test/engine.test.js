'use strict';
const test = require('node:test'), assert = require('node:assert');
const E = require('../engine'), {choose} = require('../bot'), {analyze} = require('../analysis'), {playGame} = require('../sim');
const HEADS = 0, TAILS = .9, dice = n => (n - 1) / 6 + .01;
const FILL = ['mega-man', 'roll', 'flash-man', 'spark-man', 'dive-man', 'wave-man', 'top-man', 'heat-man', 'drill-man', 'charge-man', 'plant-man', 'bubble-man', 'metal-man', 'skull-man', 'yamato-man', 'crash-man'];

// A battle with chosen active robots, player 0 to move with full power on everyone active
function board(mine, foes, config) {
  const s = E.createGame({seed: 5, config});
  const spare = FILL.filter(x => ![...mine, ...foes].includes(x)), used = [];
  [mine, foes].forEach((a, p) => {
    const bench = spare.splice(0, 2); used.push(...a, ...bench);
    for (const id of [...a, ...bench]) s.r[id] = {id, owner: p, hp: E.CARD[id].hp, power: a.includes(id) ? 2 : 0, fx: [], placed: null};
    Object.assign(s.players[p], {active: [...a, null, null, null].slice(0, 3), bench, hand: 3, ready: true});
  });
  s.pool = E.PLAYABLE.filter(x => !used.includes(x)); s.deck = 40 - 6 - 2 * (mine.length + foes.length);
  Object.assign(s, {phase: 'main', turn: 3, current: 0, used: {power: 0, switched: false, placed: [], def: null, off: null, nDef: 0, nOff: 0, acted: [], defied: false, forced: null}, forced: []});
  return s;
}
const can = (s, p, m) => E.legalActions(s, p).some(a => Object.entries(m).every(([k, v]) => String(a[k]) == String(v)));
const hit = (s, robot, targets, extra = {}) => E.apply(s, s.current, {type: 'attack', robot, ability: robot, targets, ...extra});
const guard = (s, robot, targets = []) => E.apply(s, s.current, {type: 'defend', robot, targets});
const place = (s, robot, target) => E.apply(s, s.current, {type: 'place', robot, target});
const end = s => { next(s); E.apply(s, s.current, {type: 'end'}); if (s.phase == 'draw') E.apply(s, s.current, {type: 'skipDraw'}) };
const next = s => { if (s.phase == 'draw') E.apply(s, s.current, {type: 'skipDraw'}) };
const lost = (s, id) => E.CARD[id].hp - s.r[id].hp;
const powers = s => s.deck + s.discard + s.players[0].hand + s.players[1].hand + Object.values(s.r).reduce((n, r) => n + r.power, 0);

test('data: 52 robots, unique names, weaknesses follow the type wheel', () => {
  assert.equal(E.ROBOTS.length, 52); assert.equal(new Set(E.ROBOTS.map(r => r.id)).size, 52);
  for (const r of E.ROBOTS) if (r.weakTo) assert.equal(r.weakTo, 'HABCDEFG'['ABCDEFGH'.indexOf(r.type)]);
  assert.deepEqual(Object.keys(E.MECH).sort(), [...E.PLAYABLE].sort());
});
test('plain hit, weakness +10, and an attack ends the turn', () => {
  let s = board(['mega-man'], ['flash-man']); hit(s, 'mega-man', ['flash-man']); assert.equal(lost(s, 'flash-man'), 30); assert.equal(s.current, 1);
  s = board(['flame-man'], ['bubble-man']); hit(s, 'flame-man', ['bubble-man']); assert.equal(lost(s, 'bubble-man'), 30); // 30 +10 weak -10 shell
});
test('power: two a turn, two on a robot, lost when switched except Top Man and Jet Propulsion', () => {
  let s = board(['mega-man', 'top-man', 'dive-man'], ['flash-man']);
  assert(!can(s, 0, {type: 'power', robot: 'mega-man'}));
  const [b1, b2] = s.players[0].bench;
  E.apply(s, 0, {type: 'power', robot: b1}); E.apply(s, 0, {type: 'power', robot: b1}); assert(!can(s, 0, {type: 'power'}));
  E.apply(s, 0, {type: 'switch', robot: 'top-man', to: b1}); assert.equal(s.r['top-man'].power, 2); assert(!can(s, 0, {type: 'switch'}));
  s = board(['mega-man', 'dive-man'], ['flash-man']); const h = s.players[0].hand;
  E.apply(s, 0, {type: 'switch', robot: 'mega-man', to: s.players[0].bench[0], jet: true}); assert.equal(s.r['mega-man'].power, 2); assert.equal(s.players[0].hand, h - 1);
  s = board(['mega-man'], ['flash-man']); E.apply(s, 0, {type: 'switch', robot: 'mega-man', to: s.players[0].bench[0]}); assert.equal(s.r['mega-man'].power, 0); assert.equal(powers(s), 40);
});
test('one defense then one attack, by different robots; no setup after a defense', () => {
  const s = board(['mega-man', 'plant-man'], ['flash-man']); guard(s, 'mega-man', ['plant-man']);
  assert(!can(s, 0, {type: 'attack', robot: 'mega-man'})); assert(can(s, 0, {type: 'attack', robot: 'plant-man'})); assert(!can(s, 0, {type: 'defend'})); assert(!can(s, 0, {type: 'power'}));
});
test('reductions last one enemy turn', () => {
  const s = board(['plant-man'], ['mega-man']); guard(s, 'plant-man'); end(s); hit(s, 'mega-man', ['plant-man']); assert.equal(s.r['plant-man'].hp, 140); // 30-20, then regrowth heals 10
  end(s); hit(s, 'mega-man', ['plant-man']); assert.equal(s.r['plant-man'].hp, 120);
});
test('dodge, but Time Stopper cannot miss', () => {
  let s = board(['toad-man'], ['mega-man']); guard(s, 'toad-man'); end(s); hit(s, 'mega-man', ['toad-man']); assert.equal(lost(s, 'toad-man'), 0);
  s = board(['toad-man'], ['flash-man']); guard(s, 'toad-man'); end(s); hit(s, 'flash-man', ['toad-man']); assert.equal(lost(s, 'toad-man'), 30);
});
test('Quick Man coin, and Cool Down turns it off', () => {
  let s = board(['mega-man'], ['quick-man']); s.forced = [TAILS]; hit(s, 'mega-man', ['quick-man']); assert.equal(lost(s, 'quick-man'), 0);
  s = board(['quick-man'], ['mega-man']); s.r['quick-man'].hp = 40; guard(s, 'quick-man'); assert.equal(s.r['quick-man'].hp, 60); end(s); s.forced = [TAILS]; hit(s, 'mega-man', ['quick-man']); assert.equal(lost(s, 'quick-man'), 30);
});
test('Wood Man counts bonuses toward 40, not reductions', () => {
  let s = board(['mega-man'], ['wood-man']); hit(s, 'mega-man', ['wood-man']); assert.equal(lost(s, 'wood-man'), 0);
  s = board(['mega-man', 'drill-man'], ['wood-man']); place(s, 'drill-man', 'wood-man'); hit(s, 'mega-man', ['wood-man']); assert.equal(lost(s, 'wood-man'), 40);
});
test('Hard Man toughens as he is hurt; Hard Knuckle and Tremor', () => {
  for (const [hp, dmg] of [[200, 30], [150, 20], [40, 20], [30, 10]]) { const s = board(['mega-man'], ['hard-man']); s.r['hard-man'].hp = hp; hit(s, 'mega-man', ['hard-man']); assert.equal(s.r['hard-man'].hp, hp - dmg) }
  const s = board(['hard-man'], ['wood-man']); guard(s, 'hard-man', ['wood-man']); assert(!E.passiveOn(s, 'wood-man')); end(s); assert(!can(s, 1, {type: 'attack'})); assert(!can(s, 1, {type: 'defend'}));
});
test('Cut Man doubles after being hurt, for his next turn only', () => {
  const s = board(['mega-man'], ['cut-man', 'dive-man']); hit(s, 'mega-man', ['cut-man']); next(s); hit(s, 'cut-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 60);
  end(s); hit(s, 'cut-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 90);
});
test('reactive damage: Fire Man once per attack, and even when the attack does nothing', () => {
  let s = board(['roll'], ['fire-man', 'mega-man', 'dive-man']); hit(s, 'roll', ['fire-man', 'mega-man', 'dive-man']); assert.equal(lost(s, 'roll'), 10);
  s = board(['wood-man'], ['mega-man']); guard(s, 'wood-man'); end(s); hit(s, 'mega-man', ['wood-man']); assert.equal(lost(s, 'wood-man'), 0); assert.equal(lost(s, 'mega-man'), 20);
});
test('deflect sends the damage back on tails', () => {
  const s = board(['metal-man'], ['mega-man']); guard(s, 'metal-man'); end(s); s.forced = [TAILS]; hit(s, 'mega-man', ['metal-man']); assert.equal(lost(s, 'metal-man'), 0); assert.equal(lost(s, 'mega-man'), 30);
});
test('Metal Blade coins; bonuses need at least one heads', () => {
  let s = board(['metal-man', 'skull-man'], ['mega-man']); place(s, 'skull-man', 'metal-man'); s.forced = [TAILS, TAILS]; hit(s, 'metal-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 0);
  s = board(['metal-man', 'skull-man'], ['mega-man']); place(s, 'skull-man', 'metal-man'); s.forced = [HEADS, HEADS]; hit(s, 'metal-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 50);
});
test('placed passives: Gaze, Disable, Light Flash; once a turn; end when the source leaves', () => {
  const s = board(['crystal-man', 'metal-man', 'flash-man'], ['mega-man', 'heat-man']);
  place(s, 'crystal-man', 'mega-man'); assert(!can(s, 0, {type: 'place', robot: 'crystal-man'})); place(s, 'metal-man', 'heat-man'); place(s, 'flash-man', 'heat-man'); end(s);
  assert(!can(s, 1, {type: 'attack', robot: 'mega-man'})); assert(!can(s, 1, {type: 'defend', robot: 'heat-man'}));
  s.forced = [TAILS]; hit(s, 'heat-man', ['metal-man']); assert.equal(lost(s, 'metal-man'), 0); next(s);
  E.apply(s, 0, {type: 'switch', robot: 'crystal-man', to: s.players[0].bench[0]}); end(s); assert(can(s, 1, {type: 'attack', robot: 'mega-man'}));
});
test('Grounded blocks and suspends debuffs', () => {
  const s = board(['crystal-man', 'charge-man'], ['spark-man', 'mega-man']); place(s, 'crystal-man', 'mega-man'); end(s);
  assert(!can(s, 1, {type: 'attack', robot: 'mega-man'})); place(s, 'spark-man', 'mega-man'); assert(can(s, 1, {type: 'attack', robot: 'mega-man'})); end(s);
  assert(!can(s, 0, {type: 'defend', robot: 'charge-man', targets: ['mega-man']})); assert(can(s, 0, {type: 'defend', robot: 'charge-man', targets: ['spark-man']}));
});
test('Aquatic Prison: no abilities, no power', () => {
  const s = board(['bubble-man'], ['mega-man']); s.r['mega-man'].power = 1; s.deck++; guard(s, 'bubble-man', ['mega-man']); end(s);
  assert(!can(s, 1, {type: 'power', robot: 'mega-man'})); assert(!can(s, 1, {type: 'attack'})); end(s); end(s); assert(can(s, 1, {type: 'attack', robot: 'mega-man'}));
});
test('Poison Pollen ticks at the end of its victim\'s turn and moves to a new target', () => {
  const s = board(['plant-man'], ['mega-man', 'dive-man']); hit(s, 'plant-man', ['mega-man']); next(s); end(s); assert.equal(lost(s, 'mega-man'), 30);
  hit(s, 'plant-man', ['dive-man']); next(s); end(s); assert.equal(lost(s, 'mega-man'), 30); assert.equal(lost(s, 'dive-man'), 30);
});
test('Heat Man rage and discard; Crash Man recoil and gamble; Toad acid; Fire Storm', () => {
  let s = board(['heat-man'], ['dive-man']); s.r['heat-man'].hp = 40; hit(s, 'heat-man', ['dive-man']); assert.equal(lost(s, 'dive-man'), 60); assert.equal(s.r['heat-man'].power, 1);
  s = board(['crash-man'], ['dive-man']); hit(s, 'crash-man', ['dive-man']); assert.equal(lost(s, 'dive-man'), 60); assert.equal(lost(s, 'crash-man'), 20);
  s = board(['crash-man'], ['dive-man']); s.forced = [TAILS]; hit(s, 'crash-man', ['dive-man'], {option: 'gamble'}); assert.equal(lost(s, 'dive-man'), 0); assert.equal(lost(s, 'crash-man'), 50);
  s = board(['toad-man', 'mega-man'], ['dive-man', 'roll']); hit(s, 'toad-man', ['dive-man', 'roll'], {option: 'acid'}); assert.equal(lost(s, 'dive-man'), 20); assert.equal(lost(s, 'mega-man'), 10); assert.equal(lost(s, 'toad-man'), 10);
  s = board(['fire-man'], ['dive-man']); s.forced = [dice(6)]; hit(s, 'fire-man', ['dive-man']); assert.equal(lost(s, 'dive-man'), 50); assert.equal(s.r['fire-man'].power, 1);
});
test('Hyper Bomb and Drill Bomb: you choose who takes the big hit', () => {
  const s = board(['bomb-man'], ['mega-man', 'dive-man', 'heat-man']); hit(s, 'bomb-man', ['dive-man', 'mega-man', 'heat-man']); assert.deepEqual(['mega-man', 'dive-man', 'heat-man'].map(x => lost(s, x)), [10, 40, 10]); // Dive Man is weak to Bomb Man
});
test('defeat: trophy, replacement, then pick one of three recruits', () => {
  const s = board(['mega-man'], ['heat-man', 'dive-man']); s.r['heat-man'].hp = 10; hit(s, 'mega-man', ['heat-man']);
  assert.deepEqual(s.players[0].trophies, ['heat-man']); assert.deepEqual(E.waitingOn(s), [1]); assert.equal(E.legalActions(s, 0).length, 0);
  const pool = s.pool.length; E.apply(s, 1, E.legalActions(s, 1)[0]); assert.equal(s.pending[0].type, 'recruit'); assert.equal(E.legalActions(s, 1).length, 3); assert.equal(E.view(s, 0).legal.length, 0);
  E.apply(s, 1, E.legalActions(s, 1)[0]); assert.equal(s.pool.length, pool - 1); assert.equal(s.current, 1); assert.equal(s.phase, 'draw'); assert.equal(s.players[1].bench.length, 2); assert.equal(powers(s), 40);
});
test('Bomb Man explodes; Tomahawk throws back; Braced; Skull Barrier once', () => {
  let s = board(['mega-man', 'dive-man'], ['bomb-man']); s.r['bomb-man'].hp = 10; hit(s, 'mega-man', ['bomb-man']); assert.equal(lost(s, 'dive-man'), 20);
  s = board(['mega-man'], ['tomahawk-man']); s.r['tomahawk-man'].hp = 10; hit(s, 'mega-man', ['tomahawk-man']); assert.equal(lost(s, 'mega-man'), 40);
  s = board(['tomahawk-man'], ['mega-man']); s.r['tomahawk-man'].hp = 30; guard(s, 'tomahawk-man'); end(s); hit(s, 'mega-man', ['tomahawk-man']); assert.equal(s.r['tomahawk-man'].hp, 30);
  s = board(['skull-man'], ['mega-man']); guard(s, 'skull-man'); assert.equal(s.r['skull-man'].power, 1); end(s); end(s); end(s); hit(s, 'mega-man', ['skull-man']); assert.equal(lost(s, 'skull-man'), 10); assert.equal(lost(s, 'mega-man'), 20); assert.equal(s.r['skull-man'].fx.length, 0);
});
test('Yamato Man leaves Honor behind', () => {
  const s = board(['mega-man'], ['yamato-man', 'dive-man']); s.r['yamato-man'].hp = 10; hit(s, 'mega-man', ['yamato-man']);
  while (s.pending.length && s.pending[0].type != 'honor') E.apply(s, 1, E.legalActions(s, 1)[0]);
  E.apply(s, 1, {type: 'honor', robot: 'dive-man'}); next(s); hit(s, 'dive-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 40);
});
test('Mega Man copies attacks from trophies, paying their cost', () => {
  const s = board(['mega-man'], ['dive-man']); s.players[0].trophies.push('crystal-man'); s.r['mega-man'].power = 1; assert(!can(s, 0, {ability: 'crystal-man'}));
  s.r['mega-man'].power = 2; hit(s, 'mega-man', ['dive-man'], {ability: 'crystal-man'}); assert.equal(lost(s, 'dive-man'), 40);
});
test('Steam Power, Immolation, regrowth at turn start', () => {
  const s = board(['mega-man'], ['charge-man', 'flame-man', 'plant-man']); s.r['flame-man'].power = 1; s.deck++; s.r['plant-man'].hp = 100; s.forced = [HEADS, dice(5)];
  const h = s.players[0].hand; end(s); assert.equal(s.r['flame-man'].power, 2); assert.equal(s.players[0].hand, h - 1); assert.equal(s.r['plant-man'].hp, 110);
});
test('draw step: 1-3 discard, 4-6 draw', () => {
  const s = board(['mega-man'], ['dive-man']); E.apply(s, 0, {type: 'end'}); s.forced = [dice(3)]; E.apply(s, 1, {type: 'draw'}); assert.equal(s.players[1].hand, 2);
  E.apply(s, 1, {type: 'end'}); s.forced = [dice(4)]; E.apply(s, 0, {type: 'draw'}); assert.equal(s.players[0].hand, 4);
});
test('third trophy wins, and the first-turn attack rule can be switched off', () => {
  let s = board(['mega-man'], ['heat-man']); s.players[0].trophies = Array(2).fill('roll'); s.r['heat-man'].hp = 10; hit(s, 'mega-man', ['heat-man']); assert.equal(s.phase, 'over'); assert.equal(s.winner, 0);
  s = board(['mega-man'], ['heat-man'], {firstTurnAttack: false}); s.turn = 1; assert(!can(s, 0, {type: 'attack'}));
});
test('illegal and malformed moves are refused without changing anything', () => {
  const s = board(['mega-man'], ['heat-man']), before = JSON.stringify(s);
  for (const a of [null, {}, {type: 'attack'}, {type: 'attack', robot: 'mega-man', ability: 'mega-man', targets: ['mega-man']}, {type: 'constructor'}]) assert.throws(() => E.apply(s, 0, a));
  assert.throws(() => E.apply(s, 1, {type: 'end'})); assert.equal(JSON.stringify(s), before);
});
test('a player never sees the other line-up early, recruit offers, the seed or the deck order', () => {
  const s = E.createGame({seed: 9}); while (s.phase == 'draft') E.apply(s, s.picker, E.legalActions(s, s.picker)[0]);
  E.apply(s, 0, E.legalActions(s, 0)[0]); const v = E.view(s, 1); assert.deepEqual(v.foe.active, [null, null, null]); assert.equal(v.foe.bench.length, 8);
  assert(!/"seed"|"rng"|"offered"|"options"/.test(JSON.stringify(v))); assert.equal(typeof v.pool, 'number');
});
test('Proto Man: 1-5 shields, 6 must shoot, once a turn', () => {
  let s = board(['proto-man', 'roll'], ['mega-man', 'dive-man']); assert(!can(s, 0, {type: 'attack', robot: 'proto-man'})); assert(!can(s, 0, {type: 'defend', robot: 'proto-man'}));
  s.forced = [dice(5)]; E.apply(s, 0, {type: 'defy', robot: 'proto-man'}); assert.equal(s.r['proto-man'].fx[0].reduce, 20); assert(!can(s, 0, {type: 'defy'})); assert(can(s, 0, {type: 'attack', robot: 'roll'}));
  s = board(['proto-man', 'roll'], ['mega-man', 'dive-man']); s.forced = [dice(6)]; E.apply(s, 0, {type: 'defy', robot: 'proto-man'}); assert(E.legalActions(s, 0).every(a => a.robot == 'proto-man' && a.type == 'attack'));
  hit(s, 'proto-man', ['mega-man', 'dive-man']); assert.equal(lost(s, 'dive-man'), 40);
  s = board(['proto-man'], ['mega-man']); s.r['proto-man'].power = 1; s.forced = [dice(6)]; E.apply(s, 0, {type: 'defy', robot: 'proto-man'}); assert(can(s, 0, {type: 'end'}));
});
test('Ice Man: Ice Cold freezes attackers next turn; Ice Block halves', () => {
  let s = board(['ice-man'], ['mega-man']); place(s, 'ice-man', 'ice-man'); guard(s, 'ice-man'); end(s); hit(s, 'mega-man', ['ice-man']); assert.equal(lost(s, 'ice-man'), 15);
  end(s); assert(!can(s, 1, {type: 'attack'})); end(s); end(s); assert(can(s, 1, {type: 'attack'}));
});
test('Elec Man zaps on a 6; Time Man draws on 2-6 and Slow caps hits', () => {
  let s = board(['mega-man'], ['elec-man']); s.forced = [dice(6)]; E.apply(s, 0, {type: 'end'}); assert.equal(s.r['mega-man'].power, 1); assert.equal(powers(s), 40);
  s = board(['time-man'], ['mega-man', 'skull-man']); guard(s, 'time-man', ['mega-man']); end(s); place(s, 'skull-man', 'mega-man'); hit(s, 'mega-man', ['time-man']); assert.equal(lost(s, 'time-man'), 10);
  s.forced = [dice(2)]; E.apply(s, 0, {type: 'draw'}); assert.equal(s.players[0].hand, 4);
});
test('Oil Man: Slider needs a slick; slick robots flip to attack', () => {
  let s = board(['oil-man', 'mega-man'], ['dive-man', 'roll']); assert(!can(s, 0, {type: 'attack', robot: 'oil-man'})); guard(s, 'oil-man', ['dive-man']); end(s);
  s.forced = [TAILS]; hit(s, 'dive-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 0); assert.equal(lost(s, 'dive-man'), 10); next(s);
  assert.deepEqual(E.legalActions(s, 0).filter(a => a.robot == 'oil-man' && a.type == 'attack').map(a => a.targets), [['dive-man']]);
  end(s); s.forced = [HEADS]; hit(s, 'dive-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 20); assert.equal(s.r['dive-man'].fx.length, 0);
});
test('Needle Man marks attackers, then hits them for 30 more', () => {
  const s = board(['needle-man', 'dive-man'], ['mega-man']); guard(s, 'needle-man'); end(s); hit(s, 'mega-man', ['dive-man']); assert.equal(lost(s, 'mega-man'), 10); next(s); hit(s, 'needle-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 60);
});
test('Magnet Man: coin for power cards; pull swaps with everything attached', () => {
  let s = board(['mega-man'], ['magnet-man']); const b = s.players[0].bench[0]; s.forced = [TAILS]; E.apply(s, 0, {type: 'power', robot: b}); assert.equal(s.r[b].power, 0); assert.equal(s.players[0].hand, 3); assert.equal(s.used.power, 1);
  s = board(['magnet-man'], ['mega-man', 'dive-man']); const x = s.players[1].bench[0]; guard(s, 'magnet-man', [x]); assert.deepEqual(E.waitingOn(s), [1]); E.apply(s, 1, {type: 'pull', robot: 'mega-man'});
  assert.deepEqual(s.players[1].active.slice(0, 2), [x, 'dive-man']); assert.equal(s.r['mega-man'].power, 2); assert.equal(s.current, 0); assert(can(s, 0, {type: 'end'}));
});
test('Bright Man survives on tails; heals by coins', () => {
  let s = board(['mega-man'], ['bright-man']); s.r['bright-man'].hp = 10; s.forced = [TAILS]; hit(s, 'mega-man', ['bright-man']); assert.equal(s.r['bright-man'].hp, 10);
  s = board(['bright-man'], ['mega-man']); s.r['bright-man'].hp = 10; s.forced = [HEADS, HEADS, HEADS, TAILS]; guard(s, 'bright-man'); assert.equal(s.r['bright-man'].hp, 40); assert.equal(s.r['bright-man'].power, 1);
});
test('Pharaoh Man: curse on his killer, blessing heals', () => {
  let s = board(['mega-man'], ['pharaoh-man']); s.r['pharaoh-man'].hp = 10; hit(s, 'mega-man', ['pharaoh-man']); while (s.pending.length) E.apply(s, 1, E.legalActions(s, 1)[0]); assert.equal(lost(s, 'mega-man'), 20);
  s = board(['pharaoh-man', 'dive-man'], ['mega-man']); s.r['dive-man'].hp = 100; guard(s, 'pharaoh-man', ['dive-man']); end(s); hit(s, 'mega-man', ['dive-man']); assert.equal(s.r['dive-man'].hp, 130);
});
test('Ring Man: Counter both ways; shakes off debuffs even under Tremor', () => {
  let s = board(['ring-man', 'dive-man'], ['mega-man']); guard(s, 'ring-man'); end(s); s.forced = [TAILS]; hit(s, 'mega-man', ['dive-man']); assert.equal(lost(s, 'dive-man'), 0); assert.equal(lost(s, 'mega-man'), 20);
  s = board(['ring-man', 'dive-man'], ['mega-man']); guard(s, 'ring-man'); end(s); s.forced = [HEADS]; hit(s, 'mega-man', ['dive-man']); assert.equal(lost(s, 'dive-man'), 30); assert.equal(lost(s, 'ring-man'), 10);
  s = board(['hard-man'], ['ring-man']); guard(s, 'hard-man', ['ring-man']); s.forced = [HEADS]; end(s); assert(can(s, 1, {type: 'attack', robot: 'ring-man'}));
});
test('Dust Man: Vacuum and Power Suction', () => {
  let s = board(['mega-man'], ['dust-man']); s.discard = 1; s.deck--; s.forced = [dice(5)]; end(s); assert.equal(s.players[1].hand, 4);
  s = board(['dust-man'], ['mega-man']); s.r['dust-man'].power = 1; s.deck++; s.forced = [dice(6)]; guard(s, 'dust-man', ['mega-man']); assert.equal(s.r['dust-man'].power, 2); assert.equal(s.r['mega-man'].power, 1); assert.equal(powers(s), 40);
});
test('Stone Man ignores debuffs but can lock himself out', () => {
  const s = board(['stone-man'], ['crystal-man', 'charge-man', 'mega-man']); s.forced = [TAILS]; hit(s, 'stone-man', ['mega-man']); assert.equal(s.r['stone-man'].power, 1); next(s);
  assert(!can(s, 1, {type: 'place', robot: 'crystal-man'})); assert(!can(s, 1, {type: 'defend', robot: 'charge-man'})); end(s); s.r['stone-man'].power = 2; s.deck--; assert(!can(s, 0, {type: 'attack'})); end(s); end(s); assert(can(s, 0, {type: 'attack'}));
});
test('Gyro Man: half on 1-4; Escape keeps power and the turn switch', () => {
  let s = board(['mega-man'], ['gyro-man']); s.forced = [dice(4)]; hit(s, 'mega-man', ['gyro-man']); assert.equal(lost(s, 'gyro-man'), 15);
  s = board(['gyro-man', 'mega-man'], ['dive-man']); const b = s.players[0].bench[0]; guard(s, 'gyro-man', [b]); assert(s.players[0].active.includes(b)); assert.equal(s.r['gyro-man'].power, 2); assert(!s.used.switched);
});
test('Star Man: shield first, then Crasher; the target cannot aim at him', () => {
  const s = board(['star-man', 'dive-man'], ['mega-man']); assert(!can(s, 0, {type: 'attack', robot: 'star-man'})); guard(s, 'star-man'); end(s); end(s); hit(s, 'star-man', ['mega-man']); assert.equal(lost(s, 'mega-man'), 50); assert.equal(s.r['star-man'].fx.length, 0);
  next(s); assert(!can(s, 1, {type: 'attack', targets: ['star-man']})); assert(can(s, 1, {type: 'attack', targets: ['dive-man']}));
});
test('Napalm Man: a second attack or a second defense, never both, by different robots', () => {
  let s = board(['napalm-man', 'mega-man', 'plant-man'], ['dive-man']); guard(s, 'plant-man'); hit(s, 'mega-man', ['dive-man']); assert.equal(s.current, 0); assert(!can(s, 0, {type: 'attack', robot: 'mega-man'})); assert(!can(s, 0, {type: 'defend'}));
  hit(s, 'napalm-man', ['dive-man']); assert.equal(s.current, 1); assert.equal(lost(s, 'dive-man'), 60); assert.equal(lost(s, 'napalm-man'), 10);
  s = board(['napalm-man', 'mega-man', 'plant-man'], ['dive-man']); guard(s, 'plant-man'); guard(s, 'mega-man', ['plant-man']); assert(!can(s, 0, {type: 'defend'})); hit(s, 'napalm-man', ['dive-man']); assert.equal(s.current, 1);
});
test('Blizzard Man hits hurt robots harder', () => { const s = board(['blizzard-man'], ['mega-man']); s.r['mega-man'].hp = 110; hit(s, 'blizzard-man', ['mega-man']); assert.equal(s.r['mega-man'].hp, 60) });
test('300 random games: nothing breaks, power cards and robots are never lost, replays match', () => {
  for (let seed = 1; seed <= 300; seed++) {
    let x = seed; const rand = n => (x = (x * 48271) % 2147483647) % n;
    const s = E.createGame({seed}), moves = [];
    while (s.phase != 'over') {
      const w = E.waitingOn(s), p = w[rand(w.length)], legal = E.legalActions(s, p); assert(legal.length, 'someone is stuck');
      const fights = legal.filter(a => a.type == 'attack'), list = fights.length && rand(2) ? fights : legal, a = list[rand(list.length)];
      E.apply(s, p, a); moves.push([p, a]); E.view(s, 0);
      if (s.phase != 'draft') assert.equal(powers(s), 40);
      const ids = [...s.pool, ...s.players.flatMap(q => [...q.active.filter(Boolean), ...q.bench, ...q.trophies])]; assert.equal(new Set(ids).size, 42); assert.equal(ids.length, 42);
      for (const r of Object.values(s.r)) assert(r.hp >= 0 && r.hp <= E.CARD[r.id].hp && r.power >= 0 && r.power <= 2);
    }
    if (seed % 10 == 0) { const t = E.createGame({seed}); for (const [p, a] of moves) E.apply(t, p, a); assert.deepEqual(t, s) }
  }
});
test('bots finish games and the analysis adds up', () => {
  const g = [1, 2, 3, 4, 5].map(n => playGame(n)), a = analyze(g); assert.equal(a.totals.games, 5);
  assert.equal(a.robots.reduce((n, r) => n + r.teams, 0), 16 * a.totals.finished);
});
