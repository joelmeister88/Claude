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

- `data/robots.json`: all 52 robots, V1.4 wording with spelling fixed. `playable` marks the 42 in the game; `note` is how the app reads unclear text.
- `mechanics.js`: what each playable robot does, as data. `engine.js`: the rules. No networking; the same seed and moves always give the same game.
- `bot.js`: the computer player. `sim.js`: many bot games. `analysis.js`: balance numbers.
- `server.js`, `store.js`, `stats-page.js`: games, records and the `/stats` page. `public/index.html`: the phone page.

## What gets recorded

Every game stores its rules version and settings, random seed, every move with how long it took, every roll, coin flip, hit (printed damage, each bonus and reduction, result), heal, defeat and switch, the board after each turn, and any notes typed with the **Note** button. Unfinished games are kept too, and a restarted server picks them up again.

`/stats` shows the totals, and **Download everything** gives the raw records without player names. Anyone with the site address can open both, and playtest notes are included as typed.

Records go to Postgres when `DATABASE_URL` is set, otherwise to files in `data/games`. **On Render's free plan files are wiped on every restart, so set `DATABASE_URL` there.**

Change `RULES` in `engine.js` whenever a rule or robot number changes. `/stats` only counts games from the current version, so old and new rules never mix.

## Decided by Joel

**The first player to defeat 3 robots wins** (the printed rules say 8). Two phones online, plus a computer opponent for testing. No item or assist cards yet. Weakness is +10 damage. Start fresh.

## Rule choices, confirmed by Joel

The written rules didn't settle these.

1. **Order of an attack:** dodge and coin flips, then doubling, then bonuses (weakness included), then Wood Man's 40+ check, then reductions, then damage, then reactive damage.
2. **"Next turn"** effects last until the end of the opponent's next turn. Switching a robot out ends everything on it.
3. **Placed passives** (Disable, Light Flash, Crystal Gaze, Penetrate, Surf, Grounded, Cracking Skulls, Well Oiled, Ice Cold) can move once per turn, and end when either robot leaves the active line.
4. **Rolled passives** (Immolation, Steam Power, Negative Field, Vacuum, Overconfidence) happen once, at the start of your turn.
5. **Turn order:** draw, then power, switching and placing in any order, then one defense, then one attack. The attack ends the turn.
6. **First turn:** the starting player may attack. They are whoever drafted second.
7. **Power cards** stay attached after use unless the card says to discard.
8. **Deck:** 40 power cards, since there are no other cards yet.
9. **Replacements:** if the robot pile runs out, you get no new robot but keep playing.
10. **Self-inflicted defeats** (Crash Man's recoil, Acid Rain) still give the opponent a trophy. If both players reach 3 at once, the player whose turn it is wins.
11. **Reactive damage** ignores bonuses, weakness and reductions.
12. **Turn limit:** 200 turns is a draw.

Readings of single robots are in each robot's `note`, shown in the game as "How this app plays it".

The readings of the 16 robots added in rules 0.2 (Proto Man, Ice Man, Elec Man, Time Man, Oil Man, Needle Man, Magnet Man, Bright Man, Pharaoh Man, Ring Man, Dust Man, Stone Man, Gyro Man, Star Man, Napalm Man, Blizzard Man) are new and not yet confirmed. The main one: Napalm Man allows 2 defensive and 1 offensive, or 1 defensive and 2 offensive.

## Robots still to add

- **Need assist cards:** Gravity Man, Wind Man.
- **Need the "other player chooses" step during an attack:** Air Man, Guts Man, Snake Man, Shadow Man, Gemini Man, Knight Man, Centaur Man.
- **Missing a type:** Bass.

## Balance numbers (rules 0.2, 1,000 computer games)

These come from a simple computer player with randomly drafted teams, so treat them as hints until people have played. Win % is for teams that started with the robot, and is accurate to about 5 points either way.

- **Stone Man is far too strong:** 75.5% wins. 200 HP, 50 damage and immunity to debuffs on one card.
- Next: Wood Man 59%, Mega Man 58%, Yamato Man 58%, Charge Man 58%. Lowest: Crash Man 41%, Oil Man 43%.
- Games to 3 average 26 turns (13 each), from 9 to 67. Games to 8 averaged 76 with the first 26 robots.
- The starting player wins 54%.
- Hands still run dry: 56% of turns end with no cards (70% in games to 8).
- In a short game most of the bench never plays, so rarely used robots drift toward 50% whatever their strength.
- Spark Man's Static swaps one card for another, so it does nothing while every card is a power card.
