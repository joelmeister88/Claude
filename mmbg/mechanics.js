'use strict';
// What each playable robot actually does, as data. engine.js has the few handlers that read this.
// place: a passive its owner puts on one active robot ('ally' = not itself, 'team' = itself too, 'enemy'); movable once per turn.
// def:   give = a status for `to` ('self' | 'ally' incl. itself | 'enemy' | 'team'); heal/count/to for healing.
// off:   dmg = damage per target, biggest first; self = damage to the attacker; discard = power cards lost.
// Status flags: reduce, react, dodge, deflect, braced, dmgUp, x2, noOff, noDef, noPassive, noPower, motion, poison, half, absorb,
// cap, slick, needle, mark, counter, star. cure = ends when healed to full; unique = only one robot has it at a time.
// Statuses last to the end of the other player's next turn unless `stays`; `untilHit` ends when attacked.
const stun = {debuff: 1, noOff: 1, noDef: 1};
module.exports = {
  'mega-man':     {pas: {copy: 1}, def: {to: 'ally', give: {reduce: 10}}, off: {dmg: [30]}},
  'roll':         {pas: {regen: 10}, def: {to: 'others', heal: 20, count: 2}, off: {dmg: [10, 10, 10]}},
  'toad-man':     {pas: {acid: 1}, def: {to: 'self', give: {dodge: 1}}, off: {dmg: [10, 10, 10]}},
  'flame-man':    {pas: {immolate: 1}, def: {to: 'team', give: {react: 10}}, off: {dmg: [30]}},
  'metal-man':    {place: 'enemy', def: {to: 'self', give: {deflect: 1}}, off: {dmg: [20], coins: 2}},
  'bubble-man':   {pas: {reduce: 10}, def: {to: 'enemy', give: {...stun, noPower: 1}}, off: {dmg: [30]}},
  'cut-man':      {pas: {fury: 1}, def: {to: 'self', give: {dodge: 1}}, off: {dmg: [30]}},
  'hard-man':     {pas: {tough: 1}, def: {to: 'enemy', give: {...stun, noPassive: 1}}, off: {dmg: [30], discard: 1}},
  'plant-man':    {pas: {regen: 10}, def: {to: 'self', give: {reduce: 20}}, off: {dmg: [20], give: {debuff: 1, stays: 1, poison: 10, cure: 1, unique: 1}}},
  'top-man':      {pas: {freeSwitch: 1}, def: {to: 'ally', give: {reduce: 10}}, off: {dmg: [10, 10, 10]}},
  'heat-man':     {pas: {rage: 1}, def: {to: 'self', give: {react: 10}}, off: {dmg: [20], discardAt: 50}},
  'wood-man':     {pas: {threshold: 40}, def: {to: 'self', give: {react: 20}}, off: {dmg: [20, 20]}},
  'crystal-man':  {place: 'enemy', def: {to: 'self', heal: 20}, off: {dmg: [40]}},
  'tomahawk-man': {pas: {lastThrow: 40}, def: {to: 'self', give: {braced: 1}}, off: {dmg: [30]}},
  'fire-man':     {pas: {teamReact: 10}, def: {to: 'self', give: {reduce: 20, react: 10}}, off: {dmg: [20], roll: [20, 20, 30, 30, 50, 50], discardAtRoll: 5}},
  'yamato-man':   {pas: {honor: 20}, def: {to: 'self', give: {deflect: 1}}, off: {dmg: [20, 20]}},
  'spark-man':    {place: 'ally', def: {to: 'self', cycle: 1}, off: {dmg: [50], discard: 2, give: stun}},
  'bomb-man':     {pas: {explode: 20}, def: {to: 'self', search: 1}, off: {dmg: [30, 10, 10], discard: 1}},
  'skull-man':    {place: 'ally', def: {to: 'self', give: {reduce: 20, react: 20, stays: 1, untilHit: 1}, discard: 1}, off: {dmg: [30]}},
  'crash-man':    {pas: {gamble: 1}, def: {to: 'enemy', give: {debuff: 1, motion: 20}}, off: {dmg: [50], self: 20}},
  'dive-man':     {pas: {jet: 1}, def: {to: 'self', give: {reduce: 30}}, off: {dmg: [20]}},
  'flash-man':    {place: 'enemy', def: {to: 'self', heal: 10}, off: {dmg: [30], sure: 1}},
  'charge-man':   {pas: {steam: 1}, def: {to: 'enemy', give: stun}, off: {dmg: [30]}},
  'drill-man':    {place: 'enemy', def: {to: 'self', give: {reduce: 20}}, off: {dmg: [20, 10]}},
  'quick-man':    {pas: {evade: 1}, def: {to: 'self', heal: 30, give: {noPassive: 1}}, off: {dmg: [40]}},
  'proto-man':    {pas: {defy: 1}, def: {to: 'self', give: {reduce: 20}}, off: {dmg: [40, 40]}},
  'ice-man':      {place: 'team', def: {to: 'self', give: {half: 1}}, off: {dmg: [20], give: stun}},
  'elec-man':     {pas: {zap: 1}, def: {to: 'self', give: {react: 10}}, off: {dmg: [40]}},
  'time-man':     {pas: {punctual: 1}, def: {to: 'enemy', give: {debuff: 1, cap: 10}}, off: {dmg: [20]}},
  'oil-man':      {place: 'ally', def: {to: 'enemy', give: {debuff: 1, stays: 1, slick: 1, unique: 1}}, off: {dmg: [40], needs: 'slick'}},
  'needle-man':   {pas: {needle: 30}, def: {to: 'team', give: {react: 10, mark: 1}}, off: {dmg: [20]}},
  'magnet-man':   {pas: {pulse: 1}, def: {to: 'foeBench', pull: 1}, off: {dmg: [30]}},
  'bright-man':   {pas: {lastLight: 1}, def: {to: 'self', flips: 10}, off: {dmg: [20], give: {debuff: 1, noOff: 1}}},
  'pharaoh-man':  {pas: {curse: 20}, def: {to: 'otherAlly', give: {absorb: 1}}, off: {dmg: [20]}},
  'ring-man':     {pas: {shakeOff: 1}, def: {to: 'team', give: {counter: 20}}, off: {dmg: [20, 20]}},
  'dust-man':     {pas: {vacuum: 1}, def: {to: 'enemy', steal: 1}, off: {dmg: [20, 10, 10], discard: 1}},
  'stone-man':    {pas: {immune: 1}, def: {to: 'self', give: {react: 10}}, off: {dmg: [50], discard: 1, lock: 1}},
  'gyro-man':     {pas: {halfRoll: 1}, def: {to: 'bench', escape: 1}, off: {dmg: [30]}},
  'star-man':     {def: {to: 'self', give: {reduce: 10, react: 10, stays: 1, untilHit: 1, shield: 1}}, off: {dmg: [50], needsSelf: 'shield', give: {debuff: 1, stays: 1, star: 1}, giveName: 'Starstruck'}},
  'napalm-man':   {pas: {command: 1}, def: {to: 'enemy', give: {debuff: 1, motion: 20}}, off: {dmg: [30, 10], self: 10}},
  'blizzard-man': {pas: {snowball: 1}, def: {to: 'self', give: {react: 10}}, off: {dmg: [10], discard: 1}},
  'wave-man':     {place: 'enemy', def: {to: 'all', heal: 10}, off: {dmg: [10, 10]}},
};
