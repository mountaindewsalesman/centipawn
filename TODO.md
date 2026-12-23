# Centipawn (formerly Chess Analyzer) — work tracker

Living to-do list for the current round of changes. Updated as agents report in.
Legend: ☐ not started · ◐ in progress · ☑ done (merged into `claude/gifted-faraday-vag5h0`)

| # | Task | Agent (model) | Status | Notes |
|---|------|---------------|--------|-------|
| 1 | Analysis: pin the best-moves bar so it doesn't scroll; show best moves in the Explorer tab; move the Maia "stretch at your level" note out of the spotlight (into Explorer) | A (haiku) | ☑ | Pinned the strip above the move list. Best lines and the Maia note now show in Explorer. Old saved comments have the note stripped. |
| 2 | Clean up the Scout and Insights tabs (cut hard) | B (sonnet) | ☑ | Insights: top-5 weaknesses with example positions, one accuracy trend, costly openings. Scout: openings by colour, tendencies, how to play them. About 250 lines cut. |
| 3 | Practice: only generate puzzles a human can solve (short, forcing, one clear answer) | C (sonnet) | ☑ | New `js/puzzlefilter.js`: ≤3 player moves, a ≥15% win-chance gap to the 2nd-best move, forced replies, no already-decided positions. Results cached. To do: Spot-the-threat and Only-move puzzles don't use the new filter yet. |
| 4 | Move classification parity with chess.com (brilliant / great / best, etc.) | D (opus) | ☑ | New `js/special.js`. **Brilliant:** real sacrifices only. A piece that is won straight back doesn't count; neither do desperado captures, check escapes or the mating move. Up to about −0.5 for the mover is allowed. **Great:** the next-best move must lose ≥10% win chance (was 15%). The 74-case test set (`node tests/classify.mjs`) went from 65 to 74 agreeing. Old reviews are re-scored automatically. chess.com has no public per-move labels; calibrated on rules, accuracies and known examples. To do: calibrate on games below 1500. |
| 5 | New **Puzzles & Board Vision** tab (lichess open puzzle DB + blindfold/"reconstruct the board" drills) | E (sonnet) | ☑ | New **Puzzles** tab with 3 modes. **Puzzles:** 6,000 lichess puzzles (0.66 MB) rated 600–2600, rating band and theme filters, local rating and streak, hint, solution. **Board Vision:** 4–16+ ply lines played in your head, then rebuild the board or answer questions; scored square by square with a diff. **Drills:** square colours, knight routes. Rebuild the data with `tools/build-puzzles.mjs`. |
| 6 | Packaging: static GitHub Pages site (no Python), data in browser storage, import/export save file (migrates the old `~/.chess-analyzer` data); fix chess.com import for fresh installs | F (sonnet) | ☑ | Static site; the Python launchers are removed. `js/backup.js` exports/imports a save file and also takes the old `~/.chess-analyzer` data as a zip or folder. Pages workflow added. chess.com: fetches directly with a retry on rate limits, clear error messages, profile links accepted. file:// opens show a warning. |
| 7 | Answer: where does the save data live? | me | ☑ | See below |
| 9 | Rebrand to **Centipawn**: round dark-blue pawn logo (`assets/logo.svg`) used for the header and favicon, deeper blue accent, renamed in the UI | me | ☑ | UI done. README updated. **You:** rename the repo on GitHub (Settings → General). |
| 8 | Merge agent branches, test, push | me | ☑ | All merged. Tested end to end on a GitHub-Pages-style path: import, analysis, Explorer, Scout, Puzzles. Also fixed the header overflow, Explorer best moves with the engine off, and Scout on accounts with no recent games. |

## Where your data lives (answer to #7)

- **It's not in the repo, and you didn't push it.** The committed `data/openings.json` and `data/explorer.bin.gz` are
  static opening tables that ship with the app. They hold none of your games.
- The old launcher (`server.py`) mirrors your library to **`~/.chess-analyzer/`** in your home folder:
  `games/*.json` for games and `kv/*.json` for settings, repertoire and practice progress. It also keeps a copy in the
  browser's IndexedDB for `http://localhost:8765`.
- So the data stays on each machine. Different copies of the folder on the same computer share it, but a friend's
  machine starts empty. After #6, the app keeps data in browser storage and offers **Export / Import save file**. Import
  accepts the old `~/.chess-analyzer` data, so you can move it across.
- Small fix: a macOS `.DS_Store` file got committed. It's harmless, but it's being removed and gitignored.

## Agent progress log
(newest last)
- A done: best-moves strip pinned, Explorer shows best lines + Maia note (merged)
- B done: Scout/Insights decluttered (merged)
- C done: practice puzzle filter (merged)
- E done: Puzzles & Board Vision tab (merged, screenshots checked)
- F done: static site + save files (merged)
- D done: classification parity (merged, 74/74 on test set)
- All merged & tested. Next: PR into main → Pages goes live.


## Round 5
| # | Task | Status | Notes |
|---|------|--------|-------|
| 26 | Square colours (a1 was light) | ☑ | Board and the Board Vision colour drill. Merged as PR #6 |
| 27 | Brilliant parity at all ratings | ☑ | The reference case is a 514-rated chess.com 13.Qd3!!: a queen sacrifice that Stockfish rates ~2.5 pawns below Qe2 at depth 24. It was ours: inaccuracy; now Brilliant. Changes: (a) **rating-aware win%**: fitted on 754k lichess positions (`tests/fit-win-curve.py`). "Close enough to best", "not worse after" and "completely winning anyway" are judged as players at the mover's rating convert, so low ratings are more lenient, as chess.com says it is. (b) Winning the material back by **promoting** no longer makes a sacrifice "pseudo" (chess.com's 30.Qxc6!!). Tried and dropped: the "looks bad at first glance" rule (depth 1–4 must dislike it). chess.com's 12.Be4!! is only 3% worse at a glance, and the rule changed nothing else. chess.com Brilliants matched: 3/3 over 2 labelled games; 74/74 rule cases; 6 Brilliants in 26 sample games across 650–2560 |
| 28 | Whole-game parity harness vs chess.com's own labels | ☑ | `tests/review-parity.mjs` reads the `[%c_effect …type;Brilliant…]` marks in PGNs exported from chess.com Game Review (`tests/fixtures/chesscom-reviewed/`). Brilliant 3/3 and Blunder 2/2. Great 0/4 (chess.com's Greats here had next-best gaps of 2–7%; lowering our 10% bar to 7% catches one, adds an extra one and raises the sample's Greats from 39 to 69, so it was left alone). Mistake/Inaccuracy also disagree on the 1575 game (chess.com is harsher near equality, milder in lost positions), also left alone for now. Of 14 PGNs sent, only 2 carried labels: chess.com writes them only for games whose Game Review has been run |
| 29 | Trickiness metric, tricky-move tag, per-player numbers, bars beside the eval bar | ☑ | `js/tricky.js`. Trickiness (0–100) = chance a player at that rating misses every holding move (Maia) × what missing costs, for positions where only 1–2 moves hold. The human pass evaluates the popular moves where needed (`h.t`). Tag at ≥60 when the move itself costs nothing: 0.31 per game on 26 sample games (`tests/tricky-sample.mjs`). Older reviews are upgraded automatically when opened (human data v4). Bar: one column split in half, each player's half on their side of the board, filling from their end |
| 30 | Trickiness: no tag/marker; say it in the move explanations instead | ☑ | The ⚡ tag, move-list mark, summary numbers/section, filter button and highlight are gone; the bar stays. Explanations add "You put Black in a tricky position: only … hold…", "You were in a tricky position … — you found it" / "… Ke8 wasn't one of them" (trickiness ≥ 60) |
| 31 | Labels fitted on 29 fully labelled chess.com reviews | ☑ | Every move's label saved with `tools/review-button.html`. Agreement 60.6% → 63.7% at depth 16 (1,942 moves, ratings 387–1034). Great: a small gap is enough after the opponent's error, a big one otherwise (16 → 39 of 77). Miss also from equal positions (37 → 52 of 90). Excellent up to 3%. Walking into a distant mate in a lost position is no longer an error. **Ratings no longer affect any label** (one rule for all matches the same 3 of 4 Brilliants, with 2 false ones instead of 4) |
| 32 | Automatic tuner for the label rules | ☑ | All rules and numbers now live in `js/labels.js`, shared by the app and `tests/fit-labels.mjs` (differential evolution; Best = Excellent for scoring; checked on players it wasn't tuned on; only changes that win in 95% of re-draws of the games are accepted). Result: Blunder from 23% (was 20), losses count 70% while still ≥80% winning. Tuning every number at once was no better than the hand-set rules on unseen players (79.1 vs 79.2%). Tried and dropped: a steeper/flatter win% curve, stricter in lost positions, an earlier Miss |
| 33 | Turning points in games won gradually | ☑ | `js/story.js`: when no move does at least half of a shift, the small steps in one direction become one stretch (≥8 plies, ≥2 steps, none above 11 points), with its three biggest steps; band on the graph. Checked on 605 decisive Lichess games with evals (≈900–2400): 24 now decided by a stretch; vague "built up slowly" 11 → 5 |

## Follow-ups (not started)
- chess.com-reviewed games from 1500+ players → check with `node tests/review-parity.mjs` that the labels hold there too (all full-label games so far are below 1050)
- Practice: apply the new filter to "Spot the threat" and "Only move" puzzles
- Board Vision: coordinates-only drill

## Round 2 (after the site went live)
| # | Task | Agent (model) | Status | Notes |
|---|------|---------------|--------|-------|
| 10 | chess.com import fails on the live site | me | ☑ | Cause: a Securly-style web filter on that device/network reroutes requests to api.chess.com, and the browser rejects the reply. Not a site bug. The app now explains this and links to your chess.com archive for a manual PGN download and import. No filter bypass was built. |
| 11 | Puzzles: a wrong move should play, show as wrong, then undo | G (haiku) | ☑ | Plays the move with sound and a red ✕ badge plus "Not the move: try again", then animates back after 0.8 s. Rating and streak logic are unchanged. |
| 12 | Board Vision redesign (clean, step-by-step flow, no layout jumps) | H (sonnet) | ☑ | Steps: Memorize → Calculate → Answer → Result, with a fixed layout. Pieces placed by clicking. Result shows ghost pieces for missing, red outlines for wrong, and lets you replay the line. Phone layout fixed. |
| 13 | chess.com relay for filtered networks | me | ☑ | `tools/chess-relay.gs`: a Google Apps Script under your own account, limited to chess.com/lichess. Set it in ⚙ Settings; used only after a direct request fails. Tested with a stand-in relay. **You:** deploy it (README → "chess.com import on filtered networks"). |

## Round 3
| # | Task | Status | Notes |
|---|------|--------|-------|
| 14 | Board Vision: no arrow drawing | ☑ | Right-click arrows only in Puzzles mode; drawings cleared when switching modes |
| 15 | A visible way out of a round | ☑ | **✕ Quit** button in Board Vision (Esc works too) and in Drills; replaces the faint "Setup" / "All drills" text links |
| 16 | In-app relay setup guide when chess.com is rerouted | ☑ | Opens automatically the first time Fetch games fails. Step-by-step dialog: Copy script, link to script.google.com, deploy settings, URL box, **Save & try again**. Also in ⚙ Settings → chess.com relay → *Step-by-step setup guide* |
| 17 | Remove the board overlay toggles/arrows in Analysis | ☑ | Best move, Threats, Hanging, Pins, Undefended and Attacked buttons removed and forced off for existing users; no engine arrow either. **Engine** (live lines) stays. Right-click drawing still works. |
| 18 | Space plays the engine's best move (like chess.com) | ☑ | Uses live lines, else the stored analysis. Disabled while solving a retry or Think-first question. Autoplay stays on its button. |
| 19 | Wider move list, no sideways scrolling | ☑ | The moves column on wide screens goes from 232 to 292 px; long variation lines wrap. |
| 20 | Remember the "last N days" number | ☑ | Saved separately for chess.com and lichess |
| 21 | **Fetch recent** button (above the days row) | ☑ | Fetches every game after the newest one already in your library for that site and username. If there are none yet, falls back to the last N days |
| 22 | Import filters: Won / Lost / Drawn · Bullet / Blitz / Rapid / Classical / Daily | ☑ | Shared by both cards and remembered. Unticked kinds aren't imported; the status line says how many were skipped |
| 23 | Remove the AI/LLM (Ollama) explanations entirely | ☑ | `js/llm.js` deleted. The Ask AI button, Ollama detection, the Settings section, `factsForLLM`, CSS and README text are all removed |

## Round 4
| # | Task | Agent (model) | Status | Notes |
|---|------|---------------|--------|-------|
| 24 | Open a position from a screenshot (paste, drop or pick an image) | I (opus) | ☑ | Runs in the browser: find the board, recognise pieces with a tiny model trained on open-licensed piece sets, then a confirm/edit dialog (side to move, flip, castling, FEN) before opening in Analysis |
| 25 | Restore the board overlays (Best move, Threats, Pins…); remove the playback buttons instead | me | ☑ | The earlier "remove arrows" request meant the ⏮ ◀ ▶▶ ▶ ⏭ buttons. Keyboard shortcuts stay, with a hint in their place |

Screenshot reader results: 99.98% of squares and 99.0% of positions exactly right on 500 held-out synthetic screenshots; 100% on 60 boards drawn in a real browser. The model is 124 KB and loads on first use. It hasn't been tried on real chess.com piece art (not licensed for training) or on 3D boards.

## Round 6
| # | Task | Status | Notes |
|---|------|--------|-------|
| 31 | Faster game review that doesn't hang at 80% | ☑ | The wait was Maia (~200 ms a position in plain JS, no progress shown, no recovery). Now a WebAssembly SIMD kernel (~21 ms, same output to 5e-7), progress at every step, and watchdogs that replace a stuck or crashed engine/worker. If Maia can't load, the review finishes engine-only and is completed at the next open. 514 game at depth 14 on 4 cores: 41 s → 10 s |
| 32 | Several turning points, and where the game was decided | ☑ | `js/story.js`: lasting shifts in rating-aware chances; at most one is "decisive". Summary, graph lines, a tag on the move, game report |
| 33 | Quieter review panel | ☑ | Verdict, short reason, better line; the rest behind More / More about this game (remembered) |
| 34 | Simpler Games page | ☑ | Search, one Filter button with removable chips, Add games dialog, Fetch new, ⋯ menu. Also fixed: the table collapsed on phones |
| 35 | Four tabs instead of seven | ☑ | Games, Analysis, Train (Your games, Puzzles, Play), Insights (Your play, Scout). Old links still work |

## Round 7
| # | Task | Status | Notes |
|---|------|--------|-------|
| 36 | Search games by opening | ☑ | Name (any word order), ECO or moves; suggestions with counts, a filter and chip, clickable openings in the table |
| 37 | Deeper, newer opening database | ☑ | Lichess games from November 2026 (was January 2016): 2.7 million games (was 4.7 million), 63,600 positions instead of 30,000, up to 16 moves deep, in a 1.9 MB file instead of 7.5 MB. Names updated to the current lichess list (3,865). Masters games can be looked up online |
| 38 | Current opening on the Analysis board | ☑ | Name and ECO follow the position, in games, variations and free analysis; links to the trainer |
| 39 | Opening trainer (Train → Openings) | ☑ | 34 written courses, 162 lines: objectives, plans, threats to answer, Learn / Drill / Play it out vs Maia. Any other named opening gets lines from Lichess data. `node tests/courses.mjs` checks each taught move with Stockfish |
| 40 | Gambits and attacks | ☑ | Alien, Martian, Fried Liver, King's, Evans, Danish, Smith-Morra, Halloween, Nakhmanson, Tennison, Stafford, Englund, Budapest, Benko, Fishing Pole, Légal, and Bxh7+ in the French and London |
