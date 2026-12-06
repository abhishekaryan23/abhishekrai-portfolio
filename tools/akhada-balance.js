/* Akhada balance check: a CPU-vs-CPU round-robin under Fair fight rules.

   How to run it:
   1. Serve the site locally (for example `python3 -m http.server 8790 --directory public`) and open
      http://localhost:8790/game/akhada/ in a browser.
   2. Paste this whole file into the browser console. It runs headless (it steps update() itself, no
      drawing), mutes the sound and prints a table when it is done.

   Every pair of fighters fights both ways REPS times, at the CPU level LEVEL (2 = Berserk). Each
   fighter's win rate should sit between about 40% and 60%; one run differs from the next by about
   5 points, so only act on a fighter that is out of range in two runs. To move a fighter, change
   their number in FAIR_TAKE (ak-game.js): higher means they take more damage. The run takes a few
   seconds per 100 pairs; it yields to the browser between pairs so the tab stays responsive.

   A second check, BERSERK_VS_HARD, plays each fighter against itself, Berserk against Hard. Berserk
   should win clearly (about 60% or more). */
(async () => {
  const REPS = 6, LEVEL = 2, ids = ORDER.slice();
  const wasMuted = SND.mute; SND.mute = true;
  const play = (a, b, la, lb) => {
    match = { mode: "versus", players: 1, lvl: la, p1: a, p2: b, stage: 0, fair: true };
    wins = [0, 0]; round = 0; stage = STAGES[0]; paused = false;
    match.list = [{ id: a, team: 0, ctrl: "cpu", lvl: la }, { id: b, team: 1, ctrl: "cpu", lvl: lb }];
    startRound();
    for (let i = 0; i < 60 * 600 && state !== "over"; i++) update();
    return wins[0] > wins[1] ? 0 : wins[1] > wins[0] ? 1 : -1;
  };
  const w = {}, n = {}, errors = [];
  for (const a of ids) for (const b of ids) {
    if (a === b) continue;
    for (let r = 0; r < REPS; r++) {
      try { const res = play(a, b, LEVEL, LEVEL); n[a] = (n[a] || 0) + 1; n[b] = (n[b] || 0) + 1; if (res === 0) w[a] = (w[a] || 0) + 1; else if (res === 1) w[b] = (w[b] || 0) + 1; }
      catch (e) { errors.push(a + " v " + b + ": " + e.stack); }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  const table = ids.map((id) => ({ fighter: id, winPct: Math.round(100 * (w[id] || 0) / n[id]), FAIR_TAKE: FAIR_TAKE[id] }));
  console.table(table.sort((x, y) => y.winPct - x.winPct));
  let bw = 0, hw = 0;
  for (const id of ids) for (let r = 0; r < 8; r++) { const left = r % 2 === 0, res = play(id, id, left ? 2 : 1, left ? 1 : 2); if (res === (left ? 0 : 1)) bw++; else if (res >= 0) hw++; }
  console.log("BERSERK_VS_HARD: Berserk won " + Math.round(100 * bw / (ids.length * 8)) + "%, Hard " + Math.round(100 * hw / (ids.length * 8)) + "%");
  SND.mute = wasMuted;
  if (errors.length) console.warn("Errors:", errors);
  $("card-end").hidden = true; $("overlay").hidden = false; $("card-menu").hidden = false; state = "menu"; demo();
})();
