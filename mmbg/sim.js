'use strict';
// node sim.js [games] [key=value rule changes]   e.g.  node sim.js 500 weakness=20 firstTurnAttack=false
// Plays bot against bot and prints the balance numbers.
const E = require('./engine'), {choose} = require('./bot'), {analyze} = require('./analysis');
function playGame(seed, config = {}) {
  let x = seed * 7919 + 1; const rand = () => (x = (x * 48271) % 2147483647) / 2147483647; // repeatable bot choices
  const s = E.createGame({seed, config, names: ['Bot 1', 'Bot 2']});
  while (s.phase != 'over') { const p = E.waitingOn(s)[0]; E.apply(s, p, choose(s, p, rand)) }
  return {finished: 1, winner: s.winner, reason: s.reason, events: s.events};
}
const {Worker, isMainThread, parentPort, workerData} = require('worker_threads');
async function playMany(n, config = {}) { // shared out over the CPU cores; same games whatever the core count
  const cores = Math.min(require('os').availableParallelism(), n);
  const parts = await Promise.all(Array.from({length: cores}, (_, k) => new Promise((ok, no) => {
    new Worker(__filename, {workerData: {sim: 1, k, cores, n, config}}).on('message', ok).on('error', no);
  })));
  return parts.flat();
}
module.exports = {playGame, playMany};
if (!isMainThread && workerData && workerData.sim) {
  const {k, cores, n, config} = workerData, out = [];
  for (let i = k + 1; i <= n; i += cores) out.push(playGame(i, config));
  parentPort.postMessage(out);
} else if (require.main === module) {
  const n = +process.argv[2] || 200, config = {};
  for (const kv of process.argv.slice(3)) { const [k, v] = kv.split('='); if (!(k in E.DEFAULTS)) { console.error(`Unknown rule "${k}". Rules: ${Object.keys(E.DEFAULTS).join(', ')}`); process.exit(1) } config[k] = JSON.parse(v) }
  const t = Date.now();
  playMany(n, config).then(games => {
    const a = analyze(games);
    console.log(`${n} games in ${((Date.now() - t) / 1000).toFixed(0)}s, rules ${E.RULES}`, config);
    console.table(a.totals);
    console.table(a.robots.map(({id, name, ...r}) => ({name, ...r})));
  });
}
