# Megaman Battle Game (MMBG)

Joel's two-player tabletop card game, played on phones: against a friend with a link, or against the computer for testing.
This folder is self-contained and shares nothing with Poker Night, so it can move to its own repository as is.
Mega Man names belong to Capcom: keep this private, or swap the names in `data/robots.json` before any public release.

```sh
npm install
npm start            # http://localhost:3000
npm test             # rules tests, then phone-sized browsers against a real server
npm run sim -- 500   # 500 computer-against-computer games, then the balance numbers
npm run sim -- 500 weakness=20 firstTurnAttack=false   # try a rule change
```

If Playwright's own browser isn't installed, set `CHROMIUM` to a Chrome or Chromium path for the tests.

## Files

- `data/robots.json`: all 52 robots, V1.4 wording with spelling fixed. `playable` marks the 26 in the game; `note` is how the app reads unclear text.
- `mechanics.js`: what each playable robot does, as data. `engine.js`: the rules. No networking; the same seed and moves always give the same game.
- `bot.js`: the computer player. `sim.js`: many bot games. `analysis.js`: balance numbers.
- `server.js`, `store.js`, `stats-page.js`: games, records and the `/stats` page. `public/index.html`: the phone page.

## What gets recorded

Every game stores its rules version and settings, random seed, every move with how long it took, every roll, coin flip, hit (printed damage, each bonus and reduction, result), heal, defeat and switch, the board after each turn, and any notes typed with the **Note** button. Unfinished games are kept too, and a restarted server picks them up again.

`/stats` shows the totals, and **Download everything** gives the raw records without player names. Anyone with the site address can open both, and playtest notes are included as typed.

Records go to Postgres when `DATABASE_URL` is set, otherwise to files in `data/games`. **On Render's free plan files are wiped on every restart, so set `DATABASE_URL` there.**

Change `RULES` in `engine.js` whenever a rule or robot number changes. `/stats` only counts games from the current version, so old and new rules never mix.

## Decided by Joel

Two phones online, plus a computer opponent for testing. No item or assist cards yet. Weakness is +10 damage. Start fresh.

## Rule choices for Joel to confirm

The rules didn't settle these, so the app picks one. Each is easy to change.

1. **Order of an attack:** dodge and coin flips, then doubling, then bonuses (weakness included), then Wood Man's 40+ check, then reductions, then damage, then reactive damage.
2. **"Next turn"** effects last until the end of the opponent's next turn. Switching a robot out ends everything on it.
3. **Placed passives** (Disable, Light Flash, Crystal Gaze, Penetrate, Surf, Grounded, Cracking Skulls) can move once per turn, and end when either robot leaves the active line.
4. **Rolled passives** (Immolation, Steam Power) happen once, at the start of your turn.
5. **Turn order:** draw, then power, switching and placing in any order, then one defense, then one attack. The attack ends the turn.
6. **First turn:** the starting player may attack. They are whoever drafted second.
7. **Power cards** stay attached after use unless the card says to discard.
8. **Deck:** 40 power cards, since there are no other cards yet.
9. **Replacements:** if the robot pile runs out, you get no new robot but keep playing.
10. **Self-inflicted defeats** (Crash Man's recoil, Acid Rain) still give the opponent a trophy. If both players reach 8 at once, the player whose turn it is wins.
11. **Reactive damage** ignores bonuses, weakness and reductions.
12. **Turn limit:** 200 turns is a draw.

Readings of single robots are in each robot's `note`, shown in the game as "How this app plays it".

## Robots still to add

- **Need assist cards:** Gravity Man, Wind Man.
- **Need the "other player chooses" step during an attack:** Air Man, Guts Man, Snake Man, Shadow Man, Gemini Man, Knight Man, Centaur Man.
- **Missing a type:** Bass.
- **Ready to build once the choices above are confirmed:** Proto Man, Ice Man, Elec Man, Time Man, Oil Man, Needle Man, Magnet Man, Bright Man, Pharaoh Man, Ring Man, Dust Man, Stone Man, Gyro Man, Star Man, Napalm Man, Blizzard Man.

## First balance numbers (rules 0.1, 1,000 computer games)

These come from a simple computer player with randomly drafted teams, so treat them as hints until people have played. Win % is for teams that started with the robot, and is accurate to about 4 points either way.

- Going first is fair: 50.6% wins.
- Games are long: 76 turns on average (38 each), from 29 to 141.
- **Hands run dry:** 70% of turns end with no cards in hand. Rolling to draw only pays off with an empty hand, where it gives half a card on average.
- Strongest: Wood Man 62%, Plant Man 59%, Hard Man 58%. Weakest: Toad Man 41%, Crash Man 41%, Cut Man 43%.
- Crystal Man looked worrying on paper but wins 50%: he is defeated about three times for every robot he defeats.
- Weakness: average length was 82 turns with no bonus, 76 with +10 and 70 with +20.
- Spark Man's Static swaps one card for another, so it does nothing while every card is a power card.
