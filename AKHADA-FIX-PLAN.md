# Akhada: fix and improvement plan

Research for /game/akhada/, December 2026. Code read: `ak-core.js`, `ak-game.js`, `ak-roster.js`,
`ak-net.js`, `ak-music.js`, `ak-frames.js`, `index.html`, `akhada.css`, the shared `/game/arcade.js` and
`/game/style.css`, and `AKHADA-PLAN.md`. Line numbers are from `origin/main` at 22b3a49.

## How it was tested

In the built-in browser pane, muted (`SND.mute = true`, music off) before any scripted play:

- **Desktop** (800 px pane) and **phone landscape** (740×360, touch emulated, full screen pad).
- **Menus:** every mode chip, the fighter grid, 1P/2P, CPU level, rules, stage, music, the end card,
  pause, Training's pause card, Back to select.
- **Arcade flow:** win → "Next fight" → next rung; lose → "Try again"; Back to select.
- **Inputs**, stepped tick by tick: D→A, D→J, D→J then A (NTSD Hell), the one-button Hell (I).
- **CPU fights, headless and sped up:** a full round-robin of all 14 fighters, both orders, 3 times
  under Fair fight (546 matches, 1,357 rounds) and twice at Full power (364 matches); 60 four-fighter
  Team battles; 168 Hard-vs-Very-hard mirror matches; 300 rounds checked for what happens after the
  K.O. call. Each tick was checked for NaN positions, invisible fighters, fighters held with no
  holder, fighters stuck in one state for 15 s, and stuck Hell cut-scenes.
- **Online** (live site, two tabs, relay only because the pane blocks WebRTC): create an invite link,
  join from the link, pick, Ready, Start, the lockstep fight begins on both screens, the guest closes
  the tab, and the host gets "Your opponent left" and the room stays open.
- **Console:** no errors from the game. The live site logs one CSP error for the Cloudflare
  Insights beacon. That comes from the whole site, not from Akhada (see "Outside Akhada" below).

What held up well: no exceptions, NaNs, invisible or stuck fighters in about 2,000 simulated
rounds. Rounds last about 37 s (middle 80%: 31–44 s), and none ran out of time. Pause, resume
countdown, Arcade progression and the whole online room flow all work.

## Planned in AKHADA-PLAN.md but not built

| Planned | State |
|---|---|
| Touch **Special** button ("Special + stick direction = that special") | Not built. The pad has Hell, Defend, Charge, Jump, Attack. Specials on glass still need Defend, stick, Attack in 30 ticks. `akhada.css` already styles an unused `.ak-sp` button. |
| "Hell" button: Hell + up = Awakened | Changed by design: one Hell button fires Awakened automatically when it is available. Fine. |
| Arcade of 6 fights | Now 9 (8 + Barbarik). The doc is out of date. |
| CPU "Legend" level | Named "Very hard". It plays worse than Hard (bug 5). |
| "Every fighter between 38% and 60%" (Status) | No longer true (bug 4). |
| Gamepads | `Arcade.bindGamepads` exists and Rollback City uses it; Akhada never calls it. |

Everything else in the plan (14 fighters, 4 stages, Arcade/Versus/Team/Training, chakra, Hell and
Awakened moves, beats, escapes, stagger, fair fight, online) is built.

---

## Part 1: bugs to fix

Ordered by how much a player would notice.

### 1. D→J followed quickly by Attack throws the special away when chakra is short
`ak-game.js:121` (and `:126`, `:286`). After D→J the game waits 9 ticks (16 on touch) in case Attack
follows, which turns it into the NTSD Hell input. If Attack does come but the fighter has under 400
chakra, `doMove("H1")` fails. The player gets "Not enough chakra" and no move: the D→J special
they paid for never happens.
**Repro:** Training, chakra "Charge it yourself", 300 chakra. Press L, D, K, then J within ~0.15 s.
Result: nothing ("Not enough chakra"). Same for D↑J then A (no hop either).
**Fix:** if the Hell move can't start, do what the timeout would have done (the D→J special, or the jump), then the attack.

### 2. The round winner can still be knocked out after "K.O."
`ak-game.js:523` (`endRound`), `ak-core.js:330` (`hurt`), `ak-game.js:243` (Awakened top-up).
After the K.O. call the world keeps running for 200 ticks. Shots, zones and Hell move leftovers
still in the air can hit the winner. The win counts, but the winner falls over during the K.O. screen
and never reaches the win pose. In 300 simulated rounds this happened once.
**Repro:** trade projectiles at low health so the loser's shot is in flight when the loser drops.
**Fix:** no damage after the round is called (`hurt` and the top-up return early in state `ko`).

### 3. Phone landscape: "Exit full screen" covers the opponent's name, face and health bar
The shared rule `public/game/style.css:164` pins `.fs-exit` to the top right in full screen. In
Akhada that is where Player 2's portrait, name and the end of the HP bar are. At 740×360 the
opponent's name is unreadable ("Jo…").
**Repro:** phone landscape (or a 740×360 touch viewport), press Fight, look at the top right.
**Fix (Akhada only, in `akhada.css`):** in full screen, put Exit next to the Pause button, below the
HUD rows.

### 4. Fair fight is not fair any more
`ak-game.js:20` (`FAIR_TAKE`), `AKHADA-PLAN.md:9-14`. In the Fair fight round-robin (546 matches, Very
hard CPUs) win rates run from **Meera 23%** to **Ghatotkacha 74%**. Jogi (64%), Raghav (65%) and Jatayu
(62%) are also above the 38–60% the design doc promises. Bhola and Mr. Rollback sit at 38%.
Full power is meant to be lopsided (Ghatotkacha 100%, Barbarik 90%), so that mode is fine.
**Fix:** per-fighter fair-fight damage-taken factors, tuned with the same headless round-robin until
everyone is within 38–62%, then update the Status line in the doc.

### 5. "Very hard" CPU plays worse than "Hard"
`ak-game.js:14-17` (`AIP`). In 168 mirror matches (same fighter, Fair fight), Hard beat Very hard 95–73.
Very hard reacts faster, but it blocks 90% of the time and attacks on almost every opening, which
drains its guard and walks it into punishes. Against a human the faster reactions still make it feel
hard, but the label is misleading and it is exploitable.
**Fix (small):** pull Very hard's `block` and `aggr` back a little and give it the punish window on
whiffed moves that Hard lacks. Check with the mirror test that Very hard beats Hard at least 60%.

### 6. Match summary says "Best combo 1 hits" and "Best combo 0 hits"
`ak-game.js:563`. Singular/plural, and a zero combo is not worth saying.
**Repro:** lose a fight without landing a hit, or win with single hits only.

### 7. Effects tied to the screen's refresh rate
`ak-game.js:768` adds buff motes to the particle list from inside `drawFighter`, and `ak-game.js:902`
counts down the lightning `zap` timer inside `draw`. On a 120 Hz screen motes appear twice as often
and the zap lasts half as long; on a 30 Hz phone in battery saver it is the reverse. These lines
should run in the 60 Hz update, not in drawing.

### 8. Online: the guest briefly sees the host's Stage picker and "Waiting for your friend"
`ak-net.js:390`. `NET.side` starts as 0, so until the room's `hello` arrives a joining player is treated
as the host for a moment.
**Repro:** open an invite link; for the first moment the Stage chips show, then vanish.
**Fix:** track the side as unknown until `hello` arrives.

### 9. Online: the connection grade blames the friend for the relay's route
`ak-net.js:376`. Over the relay, two tabs on the same machine measure about 245 ms, because traffic
goes to Marseille. The card then says "laggy, try Wi-Fi or a closer friend". When the link is via
relay, the advice should say so: "the server route is slow; a direct link usually connects in a few
seconds".

### 10. Small text drift
- `index.html:8`: the meta description says "Twelve fighters"; the game has 12 plus two to unlock.
- `AKHADA-PLAN.md:19`: "6 fights" in Arcade is now 9; the Status line's balance claim (bug 4).

---

## Part 2: improvements, ranked by fun gained for effort

Effort: S = under an hour, M = an afternoon, L = a day or more or new art. All S items stay
inside the existing files. The art items need OpenArt credits and your go-ahead.

| # | Improvement | Area | Fun | Effort |
|---|---|---|---|---|
| 1 | **Heavier hits:** hit stop 3→5 ticks on normal hits, 8–10 on the third hit of a combo and on knockdowns; a short screen shake pointed along the hit; a 2-frame white "impact flash" on big hits. | Fight feel | High | S |
| 2 | **Touch Special button** (from the original plan): hold Special + stick direction + Attack/Jump. Mobile players get the same specials without typing sequences on glass. The `.ak-sp` style is already there. | Mobile | High | S–M |
| 3 | **Gamepad support:** `Arcade.bindGamepads(onDown, onUp, …)` with D-pad/stick, A=Attack, B=Jump, X/RB=Defend, Y=Hell, LT=Charge. Two pads give couch 1v1. | Controls | High | S |
| 4 | **Kushti throw ("Dhobi Pachad")**: Attack + Defend right next to a foe who is blocking or standing turns the shove into a hip throw (unblockable, 40 damage, knockdown, 30 chakra). This is the missing answer to the CPU's 90% blocking, and it is the most akhada thing a fighter can do. | Kushti flavour, fairness | High | M |
| 5 | **Fair fight rebalance** with the headless harness (bug 4), and a "balance check" script kept in the repo so every future change can be re-run. | Balance | Medium | S |
| 6 | **Sound pass:** a dhol "dha" thump on knockdowns, a bell on round start, a conch (shankh) on a Hell move, a crowd "wah!" on 5+ hit combos. Separate pitches for light, medium and heavy hits. All synthesised, nothing to download. | Fight feel, flavour | Medium | S |
| 7 | **Hindi announcer cards:** "Pehla daur" / "Doosra daur" under "Round 1/2", "Shuru!" before "Fight!", "Jeet!" on the win screen, "Barabar" on a draw, in Devanagari with an English subtitle. | Flavour | Medium | S |
| 8 | **CPU personalities:** each fighter's AI weights its own moves (Cheel zones with kites, Bhola walks you down and throws, Meera rushes in, Ashwatthama keeps range). The CPU now picks specials mostly at random from a shared list. Fixes bug 5 as a side effect. | AI variety | High | M |
| 9 | **Arcade progress that persists:** save the ladder step, a per-fighter "cleared Arcade" medal on the select grid, best time and best combo per fighter. A reason to come back and play every fighter. | Progression | High | M |
| 10 | **Training combo trials:** 3 trials per fighter ("D→A then Hell", "3-hit string into D↓A"…) with a tick when done. Teaches the sequences, which are the hardest part for new players. | Readability, progression | Medium | M |
| 11 | **Readability:** a small "Hell ready" glow on the fighter (not just the bar) and an outline on the CPU's Hell wind-up, so a player can block it on purpose. An input display in Training. Show the opponent's chakra as a number when it is gold. | Fairness, readability | Medium | S |
| 12 | **Arena edge as a ring:** the akhada pit's rope or mud ridge drawn at the arena edges, plus a "ring-out" style bonus stagger when someone is thrown into it. | Flavour, fight feel | Medium | M |
| 13 | **Online:** rematch keeps the same fighters with one button for both players; a "best of 3/5" choice; a spectator-friendly result card ("Rai 2 – 1 Kai") that can be shared to WhatsApp. TURN fallback would raise the direct-link success rate but needs a key from your Cloudflare dashboard, so ask first. | Online | Medium | M |
| 14 | **Desktop: Fight brings the arena into view.** On an 800 px tall window the arena's floor is below the fold until you scroll. | Readability | Low–Medium | S |
| 15 | **A mitti akhada stage:** a red-earth wrestling pit at dawn, a Hanuman shrine, a guru on a charpai, clay-dust puffs on every knockdown. The game is called Akhada and has no akhada stage. Needs one OpenArt panorama (21:9, same style). | Flavour | High | L (art) |
| 16 | **Daily challenge:** a seeded daily fight (fixed fighters, stage and rule twist, e.g. "chakra refills twice as fast") with a local streak counter. | Reasons to return | Medium | M |

### Recommended first batch (needs your OK)

All bugs 1–10, plus improvements **1, 3, 5, 6, 7, 11, 14**. They are all S effort, stay in the
existing files, need no new art, and change no rules except the fair-fight numbers.
Next batch, if you want it: **2, 4, 8, 9**, the four M items that add the most fun.
The stage art (15) and TURN (13) each need your say first.

## Outside Akhada (not touched)

- The live site's CSP blocks Cloudflare Insights' `beacon.min.js` (a console error on every page).
  Either allow `static.cloudflareinsights.com` in `script-src` or turn Web Analytics off in the
  dashboard.

## Status (branch akhada-fixes)

Bugs 1–10 are fixed. Fair fight after the fix: every fighter wins 39–61% (Very hard CPUs, every pair
both ways, 6 times). Very hard now beats Hard about 69% of the time in same-fighter matches. Review: Fable
needed usage credits, so the review ran on Opus. Its one must-fix (Exit and Pause landing on the
attack buttons when an iPhone is held upright and the stage is turned sideways) is fixed, along with
its should-fixes: Team mode's two-row HUD, room for "Resume", and the Total Rollback damage after K.O.
The "Very hard" level has since been renamed **Berserk**.

### Second round: "make it super fun"

Built on the same branch after the first review:

- **Arcade story**, "Barbarik's Arrow" (`ak-story.js`): a story card when a ladder starts, each
  challenger's line before their fight (any button skips), and every fighter's own ending.
- **Fight feel:** hit stop scaled to the blow; Counter (+20%) and Punish (+10%) on the opening hit of
  a combo; First attack (+50 chakra); crowd praise for combos of 4 or more (Shabash, Zabardast,
  Kamaal, Toofani); Perfect; a drum thump on knockdowns.
- **Sound:** temple bell at "Fight!", a conch for Hell moves, crowd roar. Rounds are called in
  romanised Hindi (Pehla daur, Aakhri daur).
- **Dhobi Pachad**, a kushti throw: Attack + Defend next to a blocking, standing or charging foe.
  Unblockable, 42 damage (Bhola 55). The CPU uses it on turtles.
- **Hell readability:** gold sparks and the HELL tag for every fighter with a Hell move ready.
- **Controls:** gamepads for both players (menus too); a touch Special button; the Special bit in
  online play (NBIT 4096).
- **Arcade progress:** the ladder is saved and can be continued; clearing it puts a star on the
  fighter's portrait.
- **Dangal mode:** endless one-round bouts, health carried over plus 35%, CPU level rising every three
  bouts, best streak saved.

Fair fight round-robin after these changes (Berserk, every pair both ways, 6 times): every fighter wins
about 40–60%, and one run differs from the next by about 5 points (Cheel 0.93 → 0.97, Surya 0.99 → 0.95,
Barbarik 0.92 → 0.89). Berserk beats Hard about 61% of the time.

Review: Fable needed usage credits again, so the review ran on Opus. Fixed from it:
- Must-fix: a rare crash (old code). Surya's Surya Grahan beam read `f.beam` after a hit that Raghav's
  Counter Stance turned into a knockdown, which had cleared the beam. It now re-checks.
- Must-fix: a slowed or time-stopped thrower dropped the opponent before the slam. The hold now lasts
  the whole throw.
- The CPU threw a blocking player almost at once. It now waits until the guard has been up for a
  moment, rolls less often, and has a cooldown.
- Continue after winning a fight now offers the next fight.
- The medal no longer hides the select cursor; the old Special button colours were removed.
- Online rooms now carry a rules version (`NET_V`). Two pages on different versions cannot start a
  fight; the button says to reload.

### Third round: the rest of the list

- **Hindi touches:** "Shuru!" under "Fight!", and a kicker on the result card (Jeet!, Haar, Barabar,
  Dangal khatam, Akhada aapka hai, Abhyaas). (Improvement 7, romanised rather than Devanagari.)
- **Records (9):** the fastest Arcade clear (fighting time) and longest combo per fighter, shown
  next to the ★ on the select screen.
- **Readability (11):** the HELL tag shows the chakra number; Training shows your last presses.
  (No Hell tag on Training fighters whose bar is always full.)
- **Training combo trials (10):** three per fighter, kept in this browser.
- **CPU personalities (8):** zoners (Cheel, Surya, Ashwatthama, Barbarik, Hima, Jogi) keep their
  distance and shoot, rushers (Meera, Rai, Kai, Jatayu) run in, grapplers (Bhola, Ghatotkacha) throw
  more. Raghav and Mr. Rollback mix it up.
- **Daily challenge (16):** fighters, stage, CPU level and a twist from the date; a streak of days.
- **Share (part of 13):** a Share button on the result card (the phone's share sheet, or WhatsApp).
- **Balance script (5):** `tools/akhada-balance.js`, pasted into the browser console.
- **Fair fight:** retuned after the CPU personalities; every fighter about 40–60% (one fighter can
  move up to 10 points between runs). Berserk beats Hard about 60–65%.

Not built, and why:
- **12, the ring edge:** a rope or mud ridge would be drawn over the painted stages and change the
  rules at the walls; it waits for the mitti stage (15).
- **15, the mitti akhada stage:** needs a new painted panorama (OpenArt), which needs your OK.
- **13, the rest of online** (rematch with the same fighters, best of 3/5) and TURN: online needs a
  two-device test, and TURN needs a key from your Cloudflare dashboard.

Review of round three (Opus; the Fable review still needs usage credits, so that gate is open):
- Fixed: an Online "No contest" card could show the last offline "Jeet!" and Share; the Training
  player never got the HELL/AWAKENED tag; Daily could count yesterday's fight for today and
  "Play it again" now loads today's fight; Arcade fighting time now counts won fights only, however
  you retry; J/Enter now start the Daily fight; trial 3 needs a special right before Hell; zone and
  strike hits carry their move for the trials; Dangal share text with no bouts won; records use
  player 1's combos only; the balance script restores sound and clears pause.
- Left as is (cosmetic): the select grid in Daily highlights your saved fighter, not today's.
