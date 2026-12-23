// Maia-3 (human-like play at any rating), run locally in a worker. See vendor/maia3/.
import { DEFAULT_POSITION } from '../vendor/chess.js';

export const MAIA_STYLES = {
  natural: { label: 'Natural', desc: 'Plays like a typical human at this rating — varied, with the usual mistakes.' },
  steady: { label: 'Steady', desc: 'Sticks to the most typical moves. A bit more consistent (and a bit stronger) than its rating.' },
  wild: { label: 'Wild', desc: 'More erratic: surprising moves, more blunders, more chances for both sides.' },
  aggressive: { label: 'Aggressive', desc: 'Loves checks, captures, pawn storms and going after your king.' },
  solid: { label: 'Solid', desc: 'Castles early, trades pieces and keeps things simple.' },
};
// ---------------------------------------------------------------- ratings
// Maia is trained on Lichess games, so it takes Lichess ratings. Bots in this app are described by a chess.com
// RAPID rating (one "person"), converted with the ChessGoals survey (chessgoals.com/rating-comparison, July 2026),
// which lists the same players' ratings across sites and time controls. Columns:
// chess.com blitz, lichess blitz, lichess bullet, lichess rapid, chess.com rapid.
const CG = [
  [500, 1090, 1060, 1290, 815], [600, 1160, 1120, 1360, 905], [700, 1225, 1180, 1425, 995], [800, 1290, 1240, 1490, 1085],
  [900, 1360, 1305, 1555, 1170], [1000, 1425, 1375, 1615, 1255], [1100, 1490, 1445, 1680, 1340], [1200, 1555, 1515, 1740, 1420],
  [1300, 1620, 1585, 1795, 1500], [1400, 1685, 1660, 1850, 1580], [1500, 1755, 1735, 1905, 1655], [1600, 1820, 1815, 1960, 1730],
  [1700, 1885, 1890, 2015, 1800], [1800, 1950, 1970, 2065, 1870], [1900, 2015, 2050, 2115, 1935], [2000, 2080, 2135, 2165, 1995],
  [2200, 2210, 2300, 2260, 2110], [2400, 2340, 2465, 2355, 2215], [2600, 2475, 2635, 2445, 2300], [2800, 2610, 2800, 2530, 2375],
  [3000, 2745, 2970, 2615, 2430],
];
const COL = { ccBlitz: 0, blitz: 1, bullet: 2, rapid: 3, ccRapid: 4 };

/** piecewise-linear lookup from one column to another, extending the end segments */
function convert(x, from, to) {
  const a = COL[from], b = COL[to];
  let i = 0;
  while (i < CG.length - 2 && x > CG[i + 1][a]) i++;
  const [p, q] = [CG[i], CG[i + 1]];
  return Math.round(p[b] + ((x - p[a]) * (q[b] - p[b])) / (q[a] - p[a]));
}

export const CC_MIN = 400, CC_MAX = 2500; // chess.com rapid range offered for bots

/** chess.com time-control class from base seconds + increment (no clock counts as rapid) */
export function poolOf(tc) {
  if (!tc) return 'rapid';
  const est = tc.base / 1000 + 40 * tc.inc / 1000;
  return est < 180 ? 'bullet' : est < 600 ? 'blitz' : 'rapid';
}

// The same person plays worse with less time. In the survey's reliable middle (chess.com rapid 800–1600) a player's
// Lichess blitz rating is 160–200 below their Lichess rapid one; at the top the pools distort (rapid is deflated),
// so a single offset is used rather than the per-row gap. Bullet gets the same offset: on top of it, the clock
// penalty below applies from the first move, since a 1-minute game is spent under 60 seconds.
const FASTER = 180;

/** the Lichess rating Maia should play at for a chess.com-rapid-rated bot playing in `pool` */
export function maiaElo(ccRapid, pool = 'rapid') {
  return convert(ccRapid, 'ccRapid', 'rapid') - (pool === 'rapid' ? 0 : FASTER);
}

/** a Maia (Lichess-rapid-scale) rating back on the chess.com rapid scale */
export const ccFromMaia = (elo) => Math.max(100, convert(elo, 'rapid', 'ccRapid'));

/** what that bot's chess.com blitz rating would typically be (the same person) */
export const ccBlitzOf = (ccRapid) => Math.max(100, convert(ccRapid, 'ccRapid', 'ccBlitz'));

/**
 * How many rating points a player effectively loses with `sec` seconds left. From the 336-million-move study of
 * chess.com 3+0 games (chess.com/blog/Jordi641/hunting-for-context-in-336-million-blitz-moves): the blunder rate
 * falls about 0.87 percentage points per 100 rating points (24.6% at 800–899 → 7.3% at 2800–2899), and at 2000 it
 * rises from 12.0% (more than a minute left) to 22.7% (last 10 s) — about 1200 points' worth — with every band
 * getting worse below 30 s and again below 10 s. Piecewise: nothing above 60 s, then up to ~150 by 30 s, ~700 by
 * 10 s and ~1700 at 0 (so the last-10-s average is about 1200).
 */
export function clockPenalty(sec) {
  if (sec == null || sec >= 60) return 0;
  if (sec >= 30) return 150 * (60 - sec) / 30;
  if (sec >= 10) return 150 + 550 * (30 - sec) / 20;
  return 700 + 1000 * (10 - Math.max(0, sec)) / 10;
}

// A few workers, so game reviews (one policy per position) don't take long; Play only ever needs one at a time.
// Requests wait in a queue here and each worker gets one at a time, so a cancelled review leaves nothing behind and
// a bot's move never waits for a review. The first worker loads (and caches) the model before the others start.
const POOL = Math.max(1, Math.min(3, Math.floor(((typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4) / 3)));
const STALL_MS = 25000; // no sign of life for this long (while loading: no new data) = give up on the worker
const workers = [];
let queue = [];
let seq = 0;

function spawn() {
  const w = new Worker(new URL('./maia-worker.js', import.meta.url), { type: 'module' });
  w.job = null;
  w.ready = false;
  w.fail = (why) => {
    clearTimeout(w.timer);
    w.terminate();
    const i = workers.indexOf(w);
    if (i >= 0) workers.splice(i, 1);
    const lost = w.job ? [w.job] : [];
    // the model couldn't be loaded: whatever is waiting would fail the same way, so don't make it wait for that
    if (!w.ready && !workers.some((x) => x.ready)) { lost.push(...queue); queue = []; }
    for (const j of lost) j.reject(new Error(why));
    pump();
  };
  w.alive = () => { clearTimeout(w.timer); if (w.job || !w.ready) w.timer = setTimeout(() => w.fail('Maia stopped responding'), STALL_MS); };
  w.onmessage = (e) => {
    if (e.data.ready) w.ready = true;
    const j = w.job;
    if (j && e.data.id === j.id) { w.job = null; if (e.data.error) j.reject(new Error(e.data.error)); else j.resolve(e.data); }
    w.alive();
    if (e.data.failed) w.fail(e.data.failed); else pump();
  };
  w.onerror = (e) => w.fail(e.message || 'Maia failed to load');
  workers.push(w);
  w.alive();
  return w;
}

function pump() {
  while (queue.length) {
    let w = workers.find((x) => !x.job);
    if (!w && workers.length < POOL && workers.every((x) => x.ready)) w = spawn();
    if (!w) return;
    w.job = queue.shift();
    w.postMessage({ id: w.job.id, ...w.job.msg });
    w.alive();
  }
}

/** tests (Node, no workers): answer requests in-process with `fn(msg)` → same shape as the worker's reply */
let backend = null;
export function setMaiaBackend(fn) { backend = fn; }

function ask(msg) {
  if (backend) return Promise.resolve().then(() => backend(msg));
  return new Promise((resolve, reject) => {
    const job = { id: ++seq, msg, resolve, reject };
    if (msg.kind === 'policy') queue.push(job); else queue.unshift(job); // a bot's move goes first
    if (!workers.length) spawn();
    pump();
  });
}

/** drop the review requests that are still waiting (a cancelled analysis) */
export function cancelMaia() {
  const drop = queue.filter((j) => j.msg.kind === 'policy');
  queue = queue.filter((j) => j.msg.kind !== 'policy');
  for (const j of drop) j.reject(new Error('cancelled'));
}

/** start loading the model early (e.g. when the Play tab opens) */
export function warmMaia() { try { if (!workers.length) spawn(); } catch { /* ignore */ } }

/** UCI history for Maia: only meaningful from the standard start position */
export function maiaHistory(startFen, ucis) {
  const std = (f) => f.split(' ').slice(0, 4).join(' ');
  return startFen && std(startFen) === std(DEFAULT_POSITION) ? ucis.slice() : undefined;
}

/**
 * Maia's move for the side to move. elo: its rating; oppElo: its opponent's (defaults to the same).
 * Resolves to { move (uci), policy: [[uci, prob]…], value: { win, draw, loss } }.
 */
export function maiaMove({ fen, history, elo, oppElo = elo, style = 'natural' }) {
  return ask({ fen, history, eloSelf: elo, eloOppo: oppElo, style });
}

/**
 * How likely a human at `elo` (playing someone rated `oppElo`) is to play each legal move.
 * Resolves to { policy: [[uci, prob]…] best first, value: { win, draw, loss } }.
 */
export function maiaPolicy({ fen, history, elo, oppElo = elo }) {
  return ask({ kind: 'policy', fen, history, eloSelf: elo, eloOppo: oppElo });
}

/**
 * The (Lichess-scale) rating Maia should model one side of a reviewed game at, from the ratings in the game.
 * chess.com ratings are converted with the same survey table as the bots; a missing rating borrows the opponent's.
 */
export function reviewElo(game, color) {
  const own = +(color === 'w' ? game.whiteElo : game.blackElo) || 0;
  const r = own || +(color === 'w' ? game.blackElo : game.whiteElo) || 0;
  if (!r) return 1500;
  const cc = /chess\.com/i.test(`${game.source || ''} ${(game.headers && game.headers.Site) || ''}`);
  let elo = r;
  if (cc) elo = game.timeClass === 'bullet' ? convert(r, 'ccBlitz', 'bullet') : game.timeClass === 'blitz' ? convert(r, 'ccBlitz', 'blitz') : convert(r, 'ccRapid', 'rapid');
  return Math.max(500, Math.min(2700, Math.round(elo)));
}
