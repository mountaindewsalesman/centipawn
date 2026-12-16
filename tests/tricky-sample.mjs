#!/usr/bin/env node
// Trickiness calibration: runs the full human-aware review (Stockfish + Maia, the same pipeline as the browser) on
// every game of a multi-game PGN and reports how often the move explanations mention a tricky position (a move
// that set one for the opponent, or one the mover faced and found / missed the way out of), with --list the sentences. Raw review data is cached under tests/.cache/ so thresholds can be re-tuned with no
// engine (re-running is then only the classification step).
//
//   node tests/tricky-sample.mjs games.pgn [--depth 12] [--list]
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { NodePool, patchFileFetch } from './node-engine.mjs';
import { useNodeMaia } from './node-maia.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
const depth = +opt('--depth', 12);
const CACHE = join(HERE, '.cache');
mkdirSync(CACHE, { recursive: true });

patchFileFetch();
useNodeMaia();
const { evaluatePositions, buildReview } = await import('../js/analyzer.js');
const { humanPass } = await import('../js/human.js');
const { loadOpenings } = await import('../js/openings.js');
const { gameFromPgn } = await import('../js/games.js');
await loadOpenings();

const text = readFileSync(args[0], 'utf8');
const pgns = text.split(/\n(?=\[Event )/).map((s) => s.trim()).filter(Boolean);
const pool = new NodePool({});
let nMoves = 0, nTricky = 0;
const hist = new Array(11).fill(0);
const rows = [], specials = [];
const kinds = {};
for (const pgn of pgns) {
  const game = gameFromPgn(pgn);
  game.source = /chess\.com/i.test(pgn) ? 'chesscom' : 'lichess';
  const key = createHash('sha1').update(pgn).digest('hex').slice(0, 12);
  const f = join(CACHE, `tricky-${key}-d${depth}.json`);
  let positions;
  if (existsSync(f)) {
    positions = JSON.parse(readFileSync(f, 'utf8'));
  } else {
    positions = await evaluatePositions(game, pool, { depth });
    for (const p of positions) for (const l of p.lines) l.pv = l.pv.slice(0, 12);
      await humanPass(game, positions, pool, { depth });
    writeFileSync(f, JSON.stringify(positions));
  }
  const rev = buildReview(game, positions, depth);
  const tr = rev.trick || [];
  for (const T of tr) if (T) hist[Math.min(10, Math.floor(T.t / 10))]++;
  const tricky = rev.moves.map((r, i) => ({ r, i })).filter(({ r }) => r.trick);
  for (const { r } of tricky) for (const k of r.trick.split('+')) kinds[k] = (kinds[k] || 0) + 1;
  for (const [i, r] of rev.moves.entries()) if (r.cls === 'brilliant' || r.cls === 'great') specials.push(`${r.cls.padEnd(9)} ${game.moves[i].color === 'w' ? game.whiteElo : game.blackElo} ${Math.floor(i / 2) + 1}${game.moves[i].color === 'w' ? '.' : '...'}${game.moves[i].san}  win ${r.bestWin.toFixed(0)}→${r.playedWin.toFixed(0)}  ${game.moves[i].before}`);
  nMoves += rev.moves.length; nTricky += tricky.length;
  const s = rev.summary;
  rows.push(`${String(game.whiteElo).padStart(4)}-${String(game.blackElo).padEnd(4)} ${String(game.moves.length).padStart(3)} plies  tricky mentions ${tricky.length}` +
    (args.includes('--list') ? tricky.map(({ r, i }) => `\n    ${Math.floor(i / 2) + 1}${game.moves[i].color === 'w' ? '.' : '...'}${game.moves[i].san} [${r.trick}] ${r.comment.slice(r.comment.search(/(You|White|Black) (was|were|put)[^.]*tricky/))}`).join('') : ''));
  console.error(`${rows.length}/${pgns.length}`);
}
pool.close();
console.log(rows.join('\n'));
console.log(`\n${pgns.length} games, ${nMoves} moves: ${nTricky} explanations mention trickiness (${(nTricky / pgns.length).toFixed(2)} per game) — ${Object.entries(kinds).map(([k, v]) => `${k} ${v}`).join(', ')}`);
console.log(`\nbrilliant / great (${specials.filter((x) => x.startsWith('brilliant')).length} / ${specials.filter((x) => x.startsWith('great')).length}):\n  ` + specials.join('\n  '));
console.log('position trickiness histogram (0-9, 10-19, …, 100):', hist.join(' '));
