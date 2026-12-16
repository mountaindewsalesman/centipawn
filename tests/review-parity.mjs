#!/usr/bin/env node
// Whole-game parity with chess.com Game Review. chess.com's "Download PGN" from a reviewed game (Analysis → Share →
// PGN) marks its labels in the move comments as [%c_effect <sq>;…;type;Brilliant;…]. Drop such PGNs into
// tests/fixtures/chesscom-reviewed/ and this runs our review (engine style, the same pipeline the browser uses) on
// each, then lists every move where either side has a label and the agreement per label.
//
//   node tests/review-parity.mjs              engine cache + Stockfish for misses
//   node tests/review-parity.mjs --offline    cache only
//   node tests/review-parity.mjs --all        list every move, not just labelled ones
//   node tests/review-parity.mjs --depth 18
//   node tests/review-parity.mjs --engine     engine-only review (no Maia), like the app's "engine" review style
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const { brilliantCheck } = await import('../js/special.js');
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
      if (t && !/^(Winner|Timeout|Resign|Checkmate|Draw|Abandon|Stalemate)/.test(t[1])) out[ply] = t[1] === 'GreatFind' ? 'great' : t[1].toLowerCase();
    }
  }
  return out;
}

const pool = new NodePool({ cacheFile: join(HERE, 'fixtures/engine-cache.json'), offline: args.includes('--offline') });
const stats = {};
let files = [];
try { files = readdirSync(DIR).filter((f) => f.endsWith('.pgn')).sort(); } catch {}
for (const f of files) {
  const pgn = readFileSync(join(DIR, f), 'utf8');
  const game = gameFromPgn(pgn);
  game.reviewStyle = engineOnly ? 'engine' : 'human';
  const theirs = chesscomLabels(pgn);
  const positions = await evaluatePositions(game, pool, { depth });
  if (!engineOnly) await humanPass(game, positions, pool, { depth });
  pool.save();
  const rev = buildReview(game, positions, depth, { debug: true });
  console.log(`\n${f}  (${game.whiteElo ?? '?'} vs ${game.blackElo ?? '?'})`);
  rev.moves.forEach((r, i) => {
    const m = game.moves[i];
    const t = theirs[i];
    const special = (x) => x === 'brilliant' || x === 'great';
    if (!args.includes('--all') && !t && !special(r.cls)) return;
    const ok = !t || t === r.cls;
    if (t) { stats[t] = stats[t] || { n: 0, ok: 0 }; stats[t].n++; if (ok) stats[t].ok++; }
    if (!t && special(r.cls)) { stats['extra ' + r.cls] = stats['extra ' + r.cls] || { n: 0, ok: 0 }; stats['extra ' + r.cls].n++; }
    const tag = r.trick ? ` [tricky: ${r.trick}]` : '';
    const why = r.cls === 'brilliant' || t === 'brilliant' ? `  (${r.cls === 'brilliant' ? 'brilliant' : 'not brilliant'})` : '';
    console.log(`  ${t ? (ok ? 'ok  ' : 'FAIL') : '    '} ${String(Math.floor(i / 2) + 1).padStart(3)}${m.color === 'w' ? '. ' : '...'}${m.san.padEnd(7)} ours ${r.cls.padEnd(10)} chess.com ${(t || '–').padEnd(10)} win ${r.bestWin.toFixed(0)}→${r.playedWin.toFixed(0)}${tag}${why}${(t === 'brilliant' || t === 'great') && r.cls !== t && r.dbg ? '  [' + [r.dbg.b && 'B: ' + r.dbg.b, r.dbg.g && 'G: ' + r.dbg.g].filter(Boolean).join(' · ') + ']' : ''}`);
  });
}
pool.close();
console.log('\nper chess.com label (agree / total):');
for (const [k, v] of Object.entries(stats)) console.log(`  ${k.padEnd(18)} ${k.startsWith('extra') ? v.n + ' (we gave it, chess.com did not show one)' : v.ok + '/' + v.n}`);
