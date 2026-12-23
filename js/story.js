// The story of a game: where it turned, and which move (or slow stretch of moves) decided it.
//
// A turning point is a move after which the winning chances settle at a different level — not every swing. A blunder
// the opponent doesn't punish leaves the chances where they were, so it isn't one; a game can have none, one or
// several. When no single move did it and the level crept from one to another, the turning point is the whole stretch of
// moves, with the ones that contributed most. Chances are those of players at this game's rating (evals.js winForElo), not the engine's.
import { winForElo } from './evals.js';
import { reviewElo } from './maia.js';

/** what one more turning point has to explain (squared points × plies): higher = fewer of them */
const PENALTY = 700;
/** a level has to last this many plies to count (a blunder and the missed reply are over in two) — except at the end */
const LASTS = 3;
/** points of winning chances: how far the level has to move, and how much of that one move has to do */
const MIN_SHIFT = 12, MIN_MOVE = 8;
/** a gradual turn takes at least this many plies, in at least two steps of MIN_STEP points and none above BIG_STEP */
const MIN_STRETCH = 8, MIN_STEP = 2, BIG_STEP = 11;

/** winning chances from which a side is ahead rather than about level */
const AHEAD = 58;

/** White's winning chances (0–100) before each move and at the end, for players at this game's level */
export function chances(game, a) {
  const rated = +game.whiteElo || +game.blackElo;
  const elo = rated ? (reviewElo(game, 'w') + reviewElo(game, 'b')) / 2 : null;
  return a.positions.map((p) => winForElo(p.eval, 'w', elo));
}

/** split a series into runs of roughly constant level (least squares + a penalty per run): [{ from, to, mean }] */
function levels(ws) {
  const n = ws.length;
  const s = [0], q = [0];
  ws.forEach((w, i) => { s.push(s[i] + w); q.push(q[i] + w * w); });
  const cost = (i, j) => { const t = s[j] - s[i]; return q[j] - q[i] - t * t / (j - i); }; // of ws[i…j-1]
  const best = [-PENALTY], prev = [0];
  for (let j = 1; j <= n; j++) {
    best[j] = Infinity;
    for (let i = 0; i < j; i++) {
      if (j - i < LASTS && j < n && i > 0) continue;
      const v = best[i] + cost(i, j) + PENALTY;
      if (v < best[j]) { best[j] = v; prev[j] = i; }
    }
  }
  const out = [];
  for (let j = n; j > 0; j = prev[j]) out.unshift({ from: prev[j], to: j, mean: (s[j] - s[prev[j]]) / (j - prev[j]) });
  return out;
}

/** winning chances (0–100, one side's view) in words */
export const standing = (w) => (w >= 80 ? 'winning' : w >= AHEAD ? 'better' : w > 100 - AHEAD ? 'level' : w > 20 ? 'worse' : 'losing');

/**
 * The stretch over which the level crept from run A to run B, or null if it was too short, not made of several steps,
 * or (unless anyStep) really the work of one or two big moves: { i (its biggest step), from, to (first and last move),
 * steps (the moves that contributed most, in game order) }
 */
function stretch(ws, A, B, anyStep = false) {
  const shift = Math.abs(B.mean - A.mean), dir = Math.sign(B.mean - A.mean), near = Math.max(1, shift / 10);
  // from the last time the old level still held to the first time the new one was (nearly) reached
  let from = A.from, to = B.from;
  for (let p = A.from; p < B.from; p++) if (dir * (ws[p] - A.mean) <= near) from = p;
  while (to > from && dir * (ws[to - 1] - B.mean) >= -near) to--;
  while (to < B.to - 1 && dir * (ws[to] - B.mean) < -near) to++;
  if (to - from < MIN_STRETCH) return null;
  // what a move gained counts only as far as it was still there after the reply
  const gain = (j) => Math.min(dir * (ws[j + 1] - ws[j]), dir * (ws[Math.min(j + 2, ws.length - 1)] - ws[j]));
  const all = [];
  for (let j = from; j < to; j++) if (gain(j) >= MIN_STEP) all.push(j);
  const top = all.sort((x, y) => gain(y) - gain(x)).slice(0, 3);
  if (top.length < 2 || (!anyStep && (gain(top[0]) > BIG_STEP || gain(top[0]) + gain(top[1]) > shift * 0.75))) return null;
  return { i: top[0], from, to: to - 1, steps: top.sort((x, y) => x - y) };
}

/**
 * The turning points of a reviewed game, in game order: { i (move index), before, after (White's level of winning
 * chances around it), shift (their difference), toward ('w' | 'b'), decisive }; a gradual one also has { from, to,
 * steps } (see stretch). At most one is decisive: the one that put the winner ahead for good (none in a draw, or when
 * the winner wasn't ahead at the end).
 */
export function turningPoints(game, a) {
  const ws = chances(game, a);
  if (ws.length < 4) return [];
  const runs = levels(ws);
  const out = [];
  const push = (A, B, t) => {
    const shift = B.mean - A.mean;
    if (Math.abs(shift) < MIN_SHIFT || standing(A.mean) === standing(B.mean) || out.some((x) => x.i === t.i)) return;
    out.push({ ...t, before: A.mean, after: B.mean, shift: Math.abs(shift), toward: shift > 0 ? 'w' : 'b', decisive: false });
  };
  // each border between two levels, and the move around it that did the most in its direction
  const borders = runs.slice(1).map((B, k) => {
    const A = runs[k], dir = Math.sign(B.mean - A.mean);
    let i = -1, did = 0;
    for (let j = Math.max(0, B.from - 3); j <= Math.min(ws.length - 2, B.from + 1); j++) {
      const d = (ws[j + 1] - ws[j]) * dir;
      if (d > did) { did = d; i = j; }
    }
    return { A, B, dir, i, did, single: did >= MIN_MOVE && did >= Math.abs(B.mean - A.mean) / 2 };
  });
  for (let k = 0; k < borders.length;) {
    const b = borders[k];
    // borders in one direction that no single move explains belong together
    let e = k;
    if (!b.single) while (e + 1 < borders.length && !borders[e + 1].single && borders[e + 1].dir === b.dir) e++;
    const s = b.single ? null : stretch(ws, b.A, borders[e].B);
    if (s) push(b.A, borders[e].B, s);
    else for (const x of borders.slice(k, e + 1)) if (x.did >= MIN_MOVE) push(x.A, x.B, { i: x.i });
    k = e + 1;
  }
  const winner = game.result === '1-0' ? 'w' : game.result === '0-1' ? 'b' : null;
  const of = (w) => (winner === 'w' ? w : 100 - w);
  if (winner && of(runs[runs.length - 1].mean) >= AHEAD) {
    // the last time the winner wasn't ahead yet; a winner who already was: the biggest step since anything went wrong
    const gains = out.slice(out.findLastIndex((t) => t.toward !== winner) + 1);
    const T = out.filter((t) => t.toward === winner && of(t.before) < AHEAD && of(t.after) >= AHEAD).pop()
      || gains.sort((x, y) => y.shift - x.shift)[0];
    if (T) T.decisive = true;
    else {
      // nothing stood out, yet the winner got ahead: the whole way there from the last time they weren't
      const k = runs.findLastIndex((x) => of(x.mean) < AHEAD);
      const s = k >= 0 && stretch(ws, runs[k], runs[runs.length - 1], true);
      if (s && !out.some((t) => t.i === s.i)) {
        push(runs[k], runs[runs.length - 1], s);
        const t = out.find((x) => x.i === s.i);
        if (t) t.decisive = true;
        out.sort((x, y) => (x.from ?? x.i) - (y.from ?? y.i));
      }
    }
  }
  return out;
}

/** the turning point move i belongs to: made by it, or a slow one it was a main step of */
export const turnAt = (turns, i) => turns.find((t) => (t.steps ? t.steps.includes(i) : t.i === i));

const pct = (w) => `${Math.max(1, Math.min(99, Math.round(w)))}%`;

/**
 * One sentence on where the game was decided. who(color) → { subj, Subj, poss } (coach.js person); move(i) → "24.Rc4".
 */
export function decidedText(game, a, turns, who, move) {
  const side = game.result === '1-0' ? 'w' : game.result === '0-1' ? 'b' : null;
  const ws = chances(game, a), end = ws[ws.length - 1];
  const n = turns.length;
  const changed = n > 1 ? `The game turned ${n === 2 ? 'twice' : `${n} times`}. ` : '';
  const T = turns.find((t) => t.decisive);
  if (T) {
    const v = (w) => pct(side === 'w' ? w : 100 - w);
    if (T.steps) {
      const list = T.steps.map(move), last = list.pop();
      return `${changed}No single move decided it: between ${move(T.from)} and ${move(T.to)}, ${who(side).poss} winning chances crept up from about ${v(T.before)} to ${v(T.after)}. The biggest steps were ${list.join(', ')} and ${last}.`;
    }
    return `${changed}It was decided by ${move(T.i)}: ${who(side).poss} winning chances went from about ${v(T.before)} to ${v(T.after)} and stayed there.`.replace(/^It/, 'The game');
  }
  if (!side) return `${changed}${n ? 'Neither side made it count: the game ended in a draw.' : 'Nobody ever got a lasting advantage.'}`;
  const W = who(side), was = W.subj === 'you' ? 'were' : 'was';
  const fin = side === 'w' ? end : 100 - end;
  if (fin < 100 - AHEAD) return `${changed}The position didn't decide it: ${W.subj} ${was} worse on the board when the game ended.`;
  return `${changed}No single move decided it: ${fin > AHEAD ? `the advantage built up slowly for ${W.obj || W.subj}` : 'the position was still about level when the game ended'}.`;
}
