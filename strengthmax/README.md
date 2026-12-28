# StrengthMax

Shared workout tracker for Joel and Logan, installable on a phone home screen.

- `server.js`: Node server (one dependency, `pg`). Serves `public/` and a small JSON API.
- Data: one Postgres table `docs(coll, id, data jsonb)` on Neon, with collections `targets`, `sessions`, `practice`, `meta`.
- Sign-in: one shared team PIN. Each phone stays signed in; changing `TEAM_PIN` signs everyone out.

## Environment (Render)

| Variable | |
|---|---|
| `DATABASE_URL` | Neon connection string |
| `TEAM_PIN` | the PIN both of you type once |
| `SESSION_SECRET` | random string that signs the sign-in cookie |

## Run locally

```sh
cd strengthmax
npm install
DATABASE_URL=postgres://... TEAM_PIN=1234 npm start
```
