'use strict';
// Turns recorded games into balance numbers. Used by the /stats page and by sim.js.
const {CARD, PLAYABLE} = require('./engine');
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : null, avg = (a, b) => b ? Math.round(a / b * 10) / 10 : null;

function analyze(games) {
  const done = games.filter(g => g.finished && g.winner != null && g.reason == 'trophies');
  const R = Object.fromEntries(PLAYABLE.map(id => [id, {id, name: CARD[id].name, type: CARD[id].type, teams: 0, wins: 0, activeTurns: 0, defeats: 0, kos: 0, dealt: 0, reactive: 0, taken: 0, healed: 0, off: 0, def: 0, noDamage: 0, ignored: 0}]));
  const t = {games: games.length, finished: done.length, draws: games.filter(g => g.finished && g.winner == null).length, conceded: games.filter(g => g.reason == 'concede').length, turns: 0, firstWins: 0, drafterWins: 0, emptyHands: 0, turnEnds: 0, noAttack: 0, drawTries: 0, drawGain: 0, margin: 0, weaknessHits: 0, hits: 0};
  const lengths = [];
  for (const g of done) {
    const setup = g.events.find(e => e.type == 'setup'), last = g.events[g.events.length - 1];
    t.turns += last.turn; lengths.push(last.turn);
    if (setup.first == g.winner) t.firstWins++;
    t.margin += Math.abs(last.trophies[0] - last.trophies[1]);
    const joined = (id, p) => { if (R[id]) { R[id].teams++; if (p == g.winner) R[id].wins++ } };
    let dmg = 0, atk = null;
    const closeAttack = () => { if (atk && !dmg && R[atk]) R[atk].noDamage++; atk = null; dmg = 0 };
    for (const e of g.events) {
      const r = R[e.robot];
      if (e.type == 'deal') e.teams.forEach((x, p) => x.forEach(id => joined(id, p)));
      if (e.type == 'offense') { closeAttack(); atk = e.robot; r.off++ }
      if (e.type == 'defense') r.def++;
      if (e.type == 'hit') { t.hits++; if (e.plus && e.plus.weakness) t.weaknessHits++; if (['threshold', 'dodged', 'braced', 'deflected', 'blocked', 'absorbed', 'lastLight'].includes(e.result) && R[e.target]) R[e.target].ignored++ }
      if (e.type == 'heal' && R[e.by]) R[e.by].healed += e.n;
      if (e.type == 'damage') {
        r.taken += e.lost;
        if (e.by != e.robot && R[e.by] && !['acid', 'recoil'].includes(e.how)) { if (e.how == 'offense') { R[e.by].dealt += e.lost; dmg += e.lost } else R[e.by].reactive += e.lost }
      }
      if (e.type == 'defeat') { r.defeats++; if (R[e.by] && e.by != e.robot && !['acid', 'recoil'].includes(e.how)) R[e.by].kos++ }
      if (e.type == 'draw') { t.drawTries++; t.drawGain += e.got }
      if (e.type == 'endTurn') { closeAttack(); t.turnEnds++; if (!e.hands[e.p]) t.emptyHands++; if (!e.used.off) t.noAttack++; e.board.flat().forEach(b => R[b.id] && R[b.id].activeTurns++) }
    }
  }
  lengths.sort((a, b) => a - b);
  const n = done.length;
  return {
    totals: {games: t.games, finished: n, draws: t.draws, conceded: t.conceded, avgTurns: avg(t.turns, n), shortest: lengths[0] ?? null, longest: lengths[n - 1] ?? null,
      firstPlayerWinPct: pct(t.firstWins, n), avgTrophyMargin: avg(t.margin, n), turnsEndedWithEmptyHandPct: pct(t.emptyHands, t.turnEnds), turnsWithoutAttackPct: pct(t.noAttack, t.turnEnds),
      cardsPerDraw: t.drawTries ? Math.round(t.drawGain / t.drawTries * 100) / 100 : null, weaknessHitPct: pct(t.weaknessHits, t.hits)},
    // win % counts teams that were dealt or drafted the robot at the start, so late recruits don't skew it
    robots: Object.values(R).map(r => ({id: r.id, name: r.name, type: r.type, teams: r.teams, winPct: pct(r.wins, r.teams), dmgPerTurn: avg(r.dealt, r.activeTurns / 2), reactivePerTurn: avg(r.reactive, r.activeTurns / 2), takenPerTurn: avg(r.taken, r.activeTurns / 2),
      kos: r.kos, defeats: r.defeats, koRatio: r.defeats ? Math.round(r.kos / r.defeats * 100) / 100 : null, attacks: r.off, defends: r.def, attacksForNothingPct: pct(r.noDamage, r.off), hitsShruggedOff: r.ignored, healed: r.healed, roundsActive: r.activeTurns / 2})).sort((a, b) => (b.winPct ?? -1) - (a.winPct ?? -1)),
  };
}
module.exports = {analyze};
