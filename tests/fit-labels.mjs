#!/usr/bin/env node
// Tunes the numbers in js/labels.js (RULES) so our labels agree with chess.com's own reviews as often as possible.
//
//   node tests/fit-labels.mjs            tune, and report how well it does on games it wasn't tuned on
//   node tests/fit-labels.mjs --write    also put the accepted changes into js/labels.js (then run classify.mjs + review-parity.mjs)
//
// Data: the fully labelled games in tests/fixtures/chesscom-reviewed/. Stockfish's part comes from review-parity.mjs's
// cache, so run that once after adding games. The labels are yes/no steps, so there is no gradient to follow; this
// uses differential evolution: a population of rule sets, new ones mixed from the differences between good ones.
//
// What it maximizes: agreement (Best and Excellent count as the same: which of two equal moves the engine puts first
// is chance), averaged with how well each notable label is found (F1), minus a small cost for moving away from the
// published numbers, so a number only moves when the games clearly ask for it. Brilliant's numbers are left alone:
// there are far too few examples.
//
// The honest score is the held-out one: tuned on some players' games, scored on other players' games.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chesscomLabels } from './chesscom-labels.mjs';
import { RULES, labelMove } from '../js/labels.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(HERE, 'fixtures/chesscom-reviewed'), CACHE = join(HERE, '.cache');
const DEPTH = 16;
const read = (p) => readFileSync(p, 'utf8');

// ---------------------------------------------------------------- facts per move (cached; one process per few games)

const SOURCES = ['analyzer', 'practical', 'special', 'tactics', 'human', 'evals', 'maia'].map((f) => read(join(HERE, `../js/${f}.js`))).join('');
const factsFile = (f) => join(CACHE, `facts-${f.replace('.pgn', '')}-${createHash('sha1').update(SOURCES + read(join(DIR, f))).digest('hex').slice(0, 10)}.json`);

if (process.argv[2] === '--facts') {
  const { NodePool, patchFileFetch } = await import('./node-engine.mjs');
  patchFileFetch();
  (await import('./node-maia.mjs')).useNodeMaia();
  const { humanPass } = await import('../js/human.js');
  const { evaluatePositions, buildReview } = await import('../js/analyzer.js');
  const { gameFromPgn } = await import('../js/games.js');
  await (await import('../js/openings.js')).loadOpenings();
  for (const f of process.argv.slice(3)) {
    const pgn = read(join(DIR, f)), game = gameFromPgn(pgn), theirs = chesscomLabels(pgn);
    const pool = new NodePool({ size: 1, cacheFile: join(CACHE, `parity-${f.replace('.pgn', '')}.json`) });
    const positions = await evaluatePositions(game, pool, { depth: DEPTH });
    await humanPass(game, positions, pool, { depth: DEPTH });
    pool.save(); pool.close();
    const rev = buildReview(game, positions, DEPTH, { debug: true });
    const rows = rev.moves.map((r, i) => ({ f: r.facts, j: r.judged, t: theirs[i] || null }));
    writeFileSync(factsFile(f), JSON.stringify(rows));
  }
  process.exit(0);
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.pgn') && /type;(Best|Excellent);?/.test(read(join(DIR, f)))).sort();
const todo = files.filter((f) => !existsSync(factsFile(f)));
if (todo.length) {
  console.log(`collecting the facts of ${todo.length} games…`);
  const N = Math.min(4, todo.length);
  await Promise.all(Array.from({ length: N }, (_, k) => new Promise((res, rej) => {
    fork(fileURLToPath(import.meta.url), ['--facts', ...todo.filter((_, i) => i % N === k)]).on('exit', (c) => (c ? rej(new Error('collecting facts failed')) : res()));
  })));
}
const games = files.map((f) => {
  const pgn = read(join(DIR, f));
  const elo = (c) => (new RegExp(`\\[${c}Elo "(\\d+)"`).exec(pgn) || [])[1];
  return { name: f, players: [elo('White'), elo('Black')], rows: JSON.parse(read(factsFile(f))) };
});

// ---------------------------------------------------------------- score

const NOTABLE = ['great', 'good', 'inaccuracy', 'miss', 'mistake', 'blunder'];
const merge = (c) => (c === 'best' ? 'excellent' : c);

function score(gs, R) {
  let ok = 0, exact = 0, n = 0;
  const hit = {}, a = {}, b = {};
  for (const g of gs) {
    let prev = null;
    for (const { f, j, t } of g.rows) {
      const c = labelMove(f, prev, j, R).cls;
      prev = c;
      if (!t) continue;
      const x = merge(c), y = merge(t);
      n++; exact += c === t;
      a[y] = (a[y] || 0) + 1; b[x] = (b[x] || 0) + 1;
      if (x === y) { ok++; hit[x] = (hit[x] || 0) + 1; }
    }
  }
  const f1 = NOTABLE.reduce((s, k) => s + 2 * (hit[k] || 0) / Math.max(1, (a[k] || 0) + (b[k] || 0)), 0) / NOTABLE.length;
  return { ok, exact, n, f1, acc: ok / n, hit, a, b };
}

// ---------------------------------------------------------------- search

/** where the search starts and what it is pulled towards: chess.com's published numbers, or plain guesses */
const PUBLISHED = { ...RULES, excellent: 2, good: 5, inaccuracy: 10, mistake: 20, winningEase: 1, winningFrom: 80, mateLost: 25, missFloor: 40, missMaterial: 3, missMateFloor: 30, greatAfterError: 10, greatQuiet: 10, greatFloor: 40, greatWinning: 90 };
const RANGE = {
  excellent: [1, 5, 0.5], good: [3, 9, 0.5], inaccuracy: [7, 15, 0.5], mistake: [14, 30, 1], winningEase: [0.1, 1.5, 0.1], winningFrom: [65, 90, 5],
  missFloor: [15, 60, 5], greatAfterError: [2, 20, 1], greatQuiet: [6, 35, 1], greatFloor: [10, 50, 5],
};
const KEYS = Object.keys(RANGE);
const PULL = 0.03; // cost of moving one number across its whole range
const legal = (R) => R.excellent < R.good && R.good < R.inaccuracy && R.inaccuracy < R.mistake;
const goal = (gs, R) => {
  if (!legal(R)) return -1;
  const s = score(gs, R);
  return (s.acc + s.f1) / 2 - KEYS.reduce((p, k) => p + ((R[k] - PUBLISHED[k]) / (RANGE[k][1] - RANGE[k][0])) ** 2, 0) * PULL;
};
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const snap = (k, v) => { const [lo, hi, st] = RANGE[k]; return +Math.max(lo, Math.min(hi, Math.round(v / st) * st)).toFixed(2); };

function tune(gs, seed = 1, { size = 36, rounds = 70, keys = KEYS } = {}) {
  const r = rng(seed), pick = (n) => Math.floor(r() * n);
  let pop = Array.from({ length: size }, (_, i) => {
    const R = { ...PUBLISHED };
    if (i) for (const k of keys) R[k] = snap(k, PUBLISHED[k] + (r() - 0.5) * (RANGE[k][1] - RANGE[k][0]) * 0.7);
    return { R, g: goal(gs, R) };
  });
  for (let t = 0; t < rounds; t++) {
    const top = pop.reduce((x, y) => (y.g > x.g ? y : x));
    pop = pop.map((me) => {
      const p = pop[pick(size)], q = pop[pick(size)], from = r() < 0.5 ? top : me, R = { ...me.R }, F = 0.4 + r() * 0.5;
      for (const k of keys) if (r() < 0.5) R[k] = snap(k, from.R[k] + F * (p.R[k] - q.R[k]) + (r() < 0.1 ? (pick(3) - 1) * RANGE[k][2] : 0));
      const g = goal(gs, R);
      return g >= me.g ? { R, g } : me;
    });
  }
  return pop.reduce((x, y) => (y.g > x.g ? y : x)).R;
}

// ---------------------------------------------------------------- held-out check + report

/** games of the same two players stay together, so a fold is always scored on players the tuning never saw */
function folds(k, seed) {
  const by = {}, r = rng(seed);
  for (const g of games) (by[[...g.players].sort().join('/')] ||= []).push(g);
  const out = Array.from({ length: k }, () => []);
  for (const gs of Object.values(by).map((x) => [x, x.length + r() * 4]).sort((a, b) => b[1] - a[1]).map((x) => x[0])) out.reduce((x, y) => (y.length < x.length ? y : x)).push(...gs);
  return out;
}
const pct = (x) => (100 * x).toFixed(1) + '%';
const line = (name, s) => console.log(`${name.padEnd(64)} ${pct(s.acc).padStart(6)}   ${s.f1.toFixed(3)}   ${pct(s.exact / s.n)}`);
const add = (ss) => { // several folds scored as one
  const o = { ok: 0, exact: 0, n: 0, hit: {}, a: {}, b: {} };
  for (const s of ss) { o.ok += s.ok; o.exact += s.exact; o.n += s.n; for (const m of ['hit', 'a', 'b']) for (const [k, v] of Object.entries(s[m])) o[m][k] = (o[m][k] || 0) + v; }
  o.acc = o.ok / o.n;
  o.f1 = NOTABLE.reduce((s, k) => s + 2 * (o.hit[k] || 0) / Math.max(1, (o.a[k] || 0) + (o.b[k] || 0)), 0) / NOTABLE.length;
  return o;
};

// three different ways of splitting the games into five parts, pooled: one split alone is off by about a point either way
const SPLITS = [1, 2, 3].map((seed) => folds(5, seed));
const heldOut = (opt) => add(SPLITS.flatMap((F, s) => F.map((te, i) => score(te, tune(games.filter((g) => !te.includes(g)), 10 * s + i + 1, opt)))));
console.log(`${games.length} games, ${score(games, RULES).n} labelled moves\n\n${' '.repeat(64)}  agree   notable  telling Best from Excellent`);
line('published numbers', score(games, PUBLISHED));
line('in the app now', score(games, RULES));
const held = heldOut();
line('tuned, on players it never saw', held);
if (process.argv.includes('--ablate')) for (const ks of [['winningEase', 'winningFrom'], ['good', 'inaccuracy', 'mistake'], ['greatFloor', 'missFloor'], ['greatAfterError', 'greatQuiet']]) line(`  … without tuning ${ks.join(', ')}`, heldOut({ keys: KEYS.filter((x) => !ks.includes(x)) }));

const best = [1, 2, 3].map((s) => tune(games, s)).reduce((x, y) => (goal(games, y) > goal(games, x) ? y : x));
line('tuned on all (flattering)', score(games, best));

// which of those changes do the games really support? One at a time, starting from the app's numbers: a change is
// accepted when it is better in 95% of 2,000 random re-draws of the games (so not thanks to one or two of them)
const tally = (R) => games.map((g) => score([g], R));
const mean = (o) => (o.acc + o.f1) / 2;
function support(A, B) {
  const a = tally(A), b = tally(B), r = rng(7);
  let wins = 0;
  for (let k = 0; k < 2000; k++) {
    const ix = games.map(() => Math.floor(r() * games.length));
    if (mean(add(ix.map((i) => b[i]))) > mean(add(ix.map((i) => a[i])))) wins++;
  }
  return wins / 2000;
}
let accepted = { ...RULES };
const GROUPS = [['winningEase', 'winningFrom'], ...KEYS.filter((k) => !k.startsWith('winning')).map((k) => [k])];
const tried = {};
for (let more = true; more;) {
  more = false;
  let top = null;
  for (const ks of GROUPS.filter((g) => g.some((k) => best[k] !== accepted[k]))) {
    const R = { ...accepted, ...Object.fromEntries(ks.map((k) => [k, best[k]])) };
    if (!legal(R)) continue;
    const p = support(accepted, R);
    for (const k of ks) tried[k] = p;
    if (p >= 0.95 && (!top || p > top.p)) top = { p, R };
  }
  if (top) { accepted = top.R; more = true; }
}

console.log('\nnumber            published    now  tuned   better in   accepted');
for (const k of KEYS) console.log(`${k.padEnd(18)}${String(PUBLISHED[k]).padStart(8)}${String(RULES[k]).padStart(7)}${String(best[k]).padStart(7)}${(best[k] === RULES[k] ? '–' : pct(tried[k] ?? 0)).padStart(12)}   ${accepted[k] !== RULES[k] ? accepted[k] : ''}`);
const now = score(games, RULES), then = score(games, accepted);
console.log('');
line('with the accepted changes', then);
console.log(`\nlabel        chess.com   now: right/given   accepted: right/given`);
for (const k of ['excellent', ...NOTABLE]) console.log(`${(k === 'excellent' ? 'best+excellent' : k).padEnd(15)}${String(then.a[k]).padStart(6)}${`${now.hit[k] || 0}/${now.b[k] || 0}`.padStart(18)}${`${then.hit[k] || 0}/${then.b[k] || 0}`.padStart(22)}`);

if (process.argv.includes('--write')) {
  const p = join(HERE, '../js/labels.js');
  let src = read(p);
  for (const k of KEYS) src = src.replace(new RegExp(`(\\n  ${k}: )[\\d.]+,`), `$1${accepted[k]},`);
  writeFileSync(p, src);
  console.log('\nwritten to js/labels.js — now run tests/classify.mjs and tests/review-parity.mjs, and raise REVIEW_VERSION in js/analyzer.js');
}
