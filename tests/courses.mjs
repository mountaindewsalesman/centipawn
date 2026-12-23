// Checks the opening courses (js/courses-data.js): every line is legal, asks one consistent move per position, ends on
// your move, and Stockfish agrees with every move the course tells you to play. A move marked "!" in the
// course (a deliberate sacrifice) may cost more. A line with
// `alt: true` may choose a different move than the lines before it.
//   node tests/courses.mjs [course id …] [--v]     --v prints every move with its evaluation
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { NodePool } from './node-engine.mjs';
import { COURSES, buildCourse } from '../js/courses.js';
import { useExplorerData, explorerMoves } from '../js/explorer.js';

const DEPTH = 16, args = process.argv.slice(2), verbose = args.includes('--v'), ids = args.filter((a) => !a.startsWith('--'));
const cacheFile = fileURLToPath(new URL('./.cache/courses.json', import.meta.url));
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
const pool = new NodePool({ size: 4 });
const cp = (l) => (l.mate !== undefined ? Math.sign(l.mate) * (10000 - Math.abs(l.mate) * 10) : l.cp);
async function ev(fen) { // from the side to move: { v, best }
  if (cache[fen]) return cache[fen];
  const r = await pool.analyse({ fen, moves: [], depth: DEPTH, multipv: 1 });
  const l = r.lines[0];
  return (cache[fen] = l ? { v: cp(l), pv: l.pv.slice(0, 6) } : { v: r.mate === 0 || !r.lines.length ? -10000 : 0, pv: [] });
}
try { useExplorerData(gunzipSync(readFileSync(fileURLToPath(new URL('../data/explorer.bin.gz', import.meta.url))))); } catch { console.log('(no explorer data: coverage not checked)'); }

mkdirSync(fileURLToPath(new URL('./.cache', import.meta.url)), { recursive: true });
const save = () => writeFileSync(cacheFile, JSON.stringify(cache));

let bad = 0;
for (const def of COURSES.filter((c) => !ids.length || ids.includes(c.id))) {
  let c;
  try { c = buildCourse(def); } catch (e) { console.log('✗', e.message); bad++; continue; }
  const say = (s) => { console.log(`  ${s}`); };
  console.log(`${def.id}: ${c.lines.length} lines`);
  const alts = new Set(c.lines.filter((l) => l.alt).flatMap((l) => l.moves.slice(l.base).map((m) => m.before + m.uci)));
  for (const [, ms] of c.tree) if (ms[0].mine && ms.filter((m) => !alts.has(m.before + m.uci)).length > 1) { bad++; say(`✗ two answers in one position: ${ms.map((m) => m.san).join(' / ')} (${ms[0].before})`); }
  const fens = new Set(c.lines.flatMap((l) => l.moves.flatMap((m) => [m.before, m.after])));
  await Promise.all([...fens].map(ev));
  const seen = new Set();
  for (const l of c.lines) {
    const last = l.moves[l.moves.length - 1];
    if (!last.mine) { bad++; say(`✗ ${l.name}: ends on the opponent's move`); }
    if (!l.moves.slice(l.base).some((m) => m.note)) { bad++; say(`✗ ${l.name}: no explanations`); }
    const row = [];
    for (const [i, m] of l.moves.entries()) {
      const P = await ev(m.before), Q = await ev(m.after);
      const loss = Math.max(0, Math.min(P.v, 1500) - Math.min(-Q.v, 1500)), mine = (m.mine ? -Q.v : Q.v);
      const no = `${Math.floor(i / 2) + 1}${i % 2 ? '…' : '.'}${m.san}`;
      row.push(`${no}(${(mine / 100).toFixed(1)})`);
      const id = m.before + m.uci;
      if (seen.has(id)) continue;
      seen.add(id);
      if (m.mine && loss > 60 && !m.gift && P.pv[0] !== m.uci && !(-Q.v > 600)) { bad++; say(`✗ ${l.name}: ${no} loses ${loss} (${P.v} → ${-Q.v}); best ${P.pv.join(' ')}`); }
      else if (m.mine && loss > 45 && verbose) say(`~ ${l.name}: ${no} costs ${loss}; best ${P.pv.slice(0, 4).join(' ')}`);
    }
    if (verbose) say(`${l.name}: ${row.slice(l.base).join(' ')}`);
  }
  save();
  // replies people really play that the course doesn't answer
  if (verbose) for (const [, ms] of c.tree) {
    if (ms[0].mine) continue;
    const rows = explorerMoves(ms[0].before) || [];
    const miss = rows.filter((r) => r.pct >= 15 && r.n >= 200 && !ms.some((m) => m.uci === r.uci));
    if (miss.length) { const k = c.lines.find((l) => l.moves.some((m) => m.before === ms[0].before)), at = k.moves.findIndex((m) => m.before === ms[0].before); say(`? after ${k.moves.slice(Math.max(0, at - 3), at).map((m) => m.san).join(' ')}: ${miss.map((r) => `${r.san} ${r.pct.toFixed(0)}%`).join(', ')} not covered`); }
  }
}
console.log(bad ? `${bad} problems` : 'all courses OK');
pool.close();
process.exit(bad ? 1 : 0);
