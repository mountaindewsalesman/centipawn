#!/usr/bin/env node
// Whole-game parity with chess.com Game Review. Save reviewed games with the button from tools/review-button.html
// (it marks every move's label as [%c_effect <sq>;…;type;Best;…]; chess.com's own PGN export marks only a few), drop
// them into tests/fixtures/chesscom-reviewed/, and this runs our review on each (the same pipeline the browser uses)
// and prints the agreement per label and which label we gave instead.
//
//   node tests/review-parity.mjs              engine cache + Stockfish for misses (first run: several minutes)
//   node tests/review-parity.mjs --moves      also list the moves where the labels differ
//   node tests/review-parity.mjs --only 482   only the files whose name contains this
//   node tests/review-parity.mjs --offline    cache only
//   node tests/review-parity.mjs --all        list every move
//   node tests/review-parity.mjs --depth 18
//   node tests/review-parity.mjs --engine     engine-only review (no Maia), like the app's "engine" review style
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { NodePool, patchFileFetch } from './node-engine.mjs';
import { useNodeMaia } from './node-maia.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const depth = +opt('--depth', 16);
const DIR = join(HERE, 'fixtures/chesscom-reviewed');

patchFileFetch();
const engineOnly = args.includes('--engine');
if (!engineOnly) useNodeMaia();
const { humanPass } = await import('../js/human.js');
const { evaluatePositions, buildReview } = await import('../js/analyzer.js');
const { loadOpenings } = await import('../js/openings.js');
const { gameFromPgn } = await import('../js/games.js');
await loadOpenings();

/** chess.com labels by ply, from the [%c_effect] comments (in move order) */
function chesscomLabels(pgn) {
  const body = pgn.replace(/^\[.*\]\s*$/gm, '');
  const out = [];
  // walk the movetext: every SAN token is a ply; a following {…} comment belongs to it
  const re = /\{([^}]*)\}|(\d+\.(?:\.\.)?)|(\$\d+)|([^\s{}$]+)/g;
  let ply = -1, m;
  while ((m = re.exec(body))) {
    if (m[4] && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(m[4])) ply++;
    else if (m[1] && ply >= 0) {
      const t = /type;([A-Za-z]+)/.exec(m[1]);
      if (t && !/^(Winner|Timeout|Resign|Checkmate|Draw|Abandon|Stalemate|Skills|Tricky)/.test(t[1])) out[ply] = t[1] === 'GreatFind' ? 'great' : t[1].toLowerCase();
    }
  }
  return out;
}

// the two oldest games use the committed cache; the others get one each in tests/.cache (not committed, they are large)
const CACHE = join(HERE, '.cache');
mkdirSync(CACHE, { recursive: true });
const COMMITTED = new Set(['514-qd3.pgn', '1575-qxc6.pgn']);
const only = opt('--only', '');
const files = readdirSync(DIR).filter((f) => f.endsWith('.pgn') && f.includes(only)).sort();
const NAMES = ['book', 'forced', 'brilliant', 'great', 'best', 'excellent', 'good', 'inaccuracy', 'miss', 'mistake', 'blunder'];
const table = {}; // chess.com label → our label → moves
let extraBrilliant = 0;

async function runFile(f) {
  const pgn = readFileSync(join(DIR, f), 'utf8');
  const game = gameFromPgn(pgn);
  game.reviewStyle = engineOnly ? 'engine' : 'human';
  const theirs = chesscomLabels(pgn);
  const cacheFile = COMMITTED.has(f) ? join(HERE, 'fixtures/engine-cache.json') : join(CACHE, `parity-${f.replace('.pgn', '')}.json`);
  const pool = new NodePool({ size: 1, cacheFile, offline: args.includes('--offline') });
  let positions;
  try {
    positions = await evaluatePositions(game, pool, { depth });
    if (!engineOnly) await humanPass(game, positions, pool, { depth });
    pool.save();
  } finally { pool.close(); }
  const rev = buildReview(game, positions, depth, { debug: true });
  const out = [];
  let ok = 0, n = 0;
  rev.moves.forEach((r, i) => {
    const m = game.moves[i], t = theirs[i];
    if (t) { n++; ok += t === r.cls; table[t] = table[t] || {}; table[t][r.cls] = (table[t][r.cls] || 0) + 1; }
    if (r.cls === 'brilliant' && t !== 'brilliant') extraBrilliant++;
    const differs = t ? t !== r.cls : r.cls === 'brilliant' || r.cls === 'great';
    if (!args.includes('--all') && !(args.includes('--moves') && differs)) return;
    const why = r.dbg && (t === 'brilliant' || t === 'great') && differs ? `  [${[r.dbg.b && 'B: ' + r.dbg.b, r.dbg.g && 'G: ' + r.dbg.g].filter(Boolean).join(' · ')}]` : '';
    out.push(`  ${t ? (differs ? 'DIFF' : 'ok  ') : '    '} ${String(Math.floor(i / 2) + 1).padStart(3)}${m.color === 'w' ? '. ' : '...'}${m.san.padEnd(7)} ours ${r.cls.padEnd(10)} chess.com ${(t || '–').padEnd(10)} win ${r.bestWin.toFixed(0)}→${r.playedWin.toFixed(0)}${why}`);
  });
  console.log([`${f.padEnd(20)} (${game.whiteElo ?? '?'} vs ${game.blackElo ?? '?'})  ${ok}/${n}`, ...out].join('\n'));
}
// a few games at a time, one engine each; the two games that share a cache file go one after the other
const queue = [files.filter((f) => COMMITTED.has(f)), ...files.filter((f) => !COMMITTED.has(f)).map((f) => [f])].filter((g) => g.length);
await Promise.all(Array.from({ length: Math.min(4, Math.max(1, os.cpus().length - 1)) }, async () => {
  while (queue.length) for (const f of queue.shift()) await runFile(f);
}));

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
let ok = 0, n = 0;
console.log(`\nrows: chess.com, columns: ours\n${' '.repeat(11)}${NAMES.map((x) => x.slice(0, 6).padStart(7)).join('')}   agree`);
for (const t of NAMES) {
  const row = table[t];
  if (!row) continue;
  ok += row[t] || 0; n += sum(row);
  console.log(`${t.padEnd(11)}${NAMES.map((x) => String(row[x] || '.').padStart(7)).join('')}   ${row[t] || 0}/${sum(row)}`);
}
console.log(`\nagreement: ${ok}/${n} (${(100 * ok / n).toFixed(1)}%) at depth ${depth}; Brilliants chess.com didn't give: ${extraBrilliant}`);
process.exit(0);
