# Ghost Deploy (archived 6 December 2026)

Ghost Deploy was the one-minute daily puzzle race that used to live at `/game/`.
It was taken off the site on 6 December 2026. Like the other files in `archive/`,
nothing here is deployed: Cloudflare only serves `public/`.

- `index.html`: the game page as it was, at `public/game/index.html`.
- `game.js`: the game itself, at `public/game/game.js`.

`/game/` is now the Games page, which lists the other games and says that
Ghost Deploy is archived, so old links still land somewhere useful.

Still in the live code, and left in place on purpose:

- `src/worker.js`: the `/api/ghost` routes (the daily ghost relay on KV). Nothing
  calls them now. The KV namespace is also used by the contact form, so keep it.
- `public/game/style.css`: a few rules written for Ghost Deploy's board. They
  are shared with Rollback Street and Akhada, so they were not pruned.
- `public/game/arcade.js`: Ghost Deploy's five hidden extras in `CATALOG`. They
  are never listed anywhere, so they do no harm.
- Rollback City (`public/game/city/sidelines2.js`): the "old cabinet" in the cafe
  still opens `/game/`, which now shows the Games page.

To bring it back, move both files back to `public/game/`, restore the Ghost
Deploy tab and footer links on the game pages, and give the Games page a new home.
