'use strict';
// Keeps one record per game (setup, every move, every event, notes) for balance work and to resume after a restart.
// Postgres when DATABASE_URL is set, otherwise one JSON file per game in data/games.
const fs = require('fs'), path = require('path');
function fileStore(dir) {
  fs.mkdirSync(dir, {recursive: true});
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) } catch (e) { console.error('Skipping bad record', f, e.message); return null } };
  return {
    kind: 'files',
    async save(g) { const f = path.join(dir, g.id + '.json'); await fs.promises.writeFile(f + '.tmp', JSON.stringify(g)); await fs.promises.rename(f + '.tmp', f) },
    async recent(n) { return fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(read).filter(Boolean).sort((a, b) => b.updated - a.updated).slice(0, n) },
  };
}
async function pgStore(url) {
  const {Pool} = require('pg'), db = new Pool({connectionString: url, max: 3});
  db.on('error', e => console.error('Database:', e.message)); // a dropped idle connection must not stop the server
  await db.query('create table if not exists mmbg_games (id text primary key, updated bigint not null, record jsonb not null)');
  return {
    kind: 'postgres',
    async save(g) { await db.query('insert into mmbg_games values ($1, $2, $3) on conflict (id) do update set updated = $2, record = $3', [g.id, g.updated, JSON.stringify(g)]) },
    async recent(n) { return (await db.query('select record from mmbg_games order by updated desc limit $1', [n])).rows.map(r => r.record) },
  };
}
module.exports = {open: async () => process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : fileStore(process.env.GAMES_DIR || path.join(__dirname, 'data', 'games'))};
