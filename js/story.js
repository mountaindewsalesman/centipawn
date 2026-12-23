// The story of a game: where it turned, and which move decided it.
//
// A turning point is a move after which the winning chances settle at a different level — not every swing. A blunder
// the opponent doesn't punish leaves the chances where they were, so it isn't one; a game can have none, one or
// several. Chances are those of players at this game's rating (evals.js winForElo), not the engine's.
import { winForElo } from './evals.js';
import { reviewElo } from './maia.js';

/** what one more turning point has to explain (squared points × plies): higher = fewer of them */
const PENALTY = 700;
/** a level has to last this many plies to count (a blunder and the missed reply are over in two) — except at the end */
const LASTS = 3;
/** points of winning chances: how far the level has to move, and how much of that one move has to do */
const MIN_SHIFT = 12, MIN_MOVE = 8;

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
 * The turning points of a reviewed game, in game order: { i (move index), before, after (White's level of winning
 * chances around it), shift (their difference), toward ('w' | 'b'), decisive }. At most one is decisive: the
 * one that put the winner ahead for good (none in a draw, or when the winner wasn't ahead at the end).
 */
export function turningPoints(game, a) {
  const ws = chances(game, a);
  if (ws.length < 4) return [];
  const runs = levels(ws);
  const out = [];
  for (let k = 1; k < runs.length; k++) {
    const A = runs[k - 1], B = runs[k], shift = B.mean - A.mean;
    // the move around the border that did the most in that direction
    let i = -1, did = 0;
    for (let j = Math.max(0, B.from - 3); j <= Math.min(ws.length - 2, B.from + 1); j++) {
      const d = (ws[j + 1] - ws[j]) * Math.sign(shift);
      if (d > did) { did = d; i = j; }
    }
    if (Math.abs(shift) < MIN_SHIFT || standing(A.mean) === standing(B.mean) || did < MIN_MOVE || out.some((t) => t.i === i)) continue; // drifted there
    out.push({ i, before: A.mean, after: B.mean, shift: Math.abs(shift), toward: shift > 0 ? 'w' : 'b', decisive: false });
  }
  const winner = game.result === '1-0' ? 'w' : game.result === '0-1' ? 'b' : null;
  const of = (w) => (winner === 'w' ? w : 100 - w);
  if (winner && of(runs[runs.length - 1].mean) >= AHEAD) {
    // the last time the winner wasn't ahead yet; a winner who already was: the biggest step since anything went wrong
    const gains = out.slice(out.findLastIndex((t) => t.toward !== winner) + 1);
    const T = out.filter((t) => t.toward === winner && of(t.before) < AHEAD && of(t.after) >= AHEAD).pop()
      || gains.sort((x, y) => y.shift - x.shift)[0];
    if (T) T.decisive = true;
  }
  return out;
}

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
    return `${changed}It was decided by ${move(T.i)}: ${who(side).poss} winning chances went from about ${v(T.before)} to ${v(T.after)} and stayed there.`.replace(/^It/, 'The game');
  }
  if (!side) return `${changed}${n ? 'Neither side made it count: the game ended in a draw.' : 'Nobody ever got a lasting advantage.'}`;
  const W = who(side), was = W.subj === 'you' ? 'were' : 'was';
  const fin = side === 'w' ? end : 100 - end;
  if (fin < 100 - AHEAD) return `${changed}The position didn't decide it: ${W.subj} ${was} worse on the board when the game ended.`;
  return `${changed}No single move decided it: ${fin > AHEAD ? `the advantage built up slowly for ${W.obj || W.subj}` : 'the position was still about level when the game ended'}.`;
}
