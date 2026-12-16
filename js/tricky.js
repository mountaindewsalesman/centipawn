// Trickiness: how hard a position is to survive for the side to move, for a player at their rating.
//
// A position is tricky when only one or two moves hold it (everything else loses real ground), and those moves
// are ones players at this rating rarely find — Maia's move probabilities at the player's rating say how often.
// The engine may well call it equal; the point is that a human is likely to go wrong. The move explanations say so
// when a move hands the opponent such a position, or when a player faced one and found (or missed) the way out.
//
// Pure functions of the stored review data: the engine lines (P.lines), the played move's result (the next
// position's eval), and the human data from human.js (h.p: Maia policy at the mover's rating; h.t: engine evals of
// the popular moves the engine lines didn't cover; h.x.alt: the same for flagged moves).
import { Chess } from '../vendor/chess.js';
import { winFor } from './evals.js';

/** a move within this many win% of the best one still "holds" the position */
export const HOLD = 10;
/** what missing every holding move costs, in win%, for full trickiness (less is scaled down) */
const FULL_STAKE = 35;
/** from this trickiness (0–100) on, a position is called tricky in the move explanations */
export const TRICKY = 60;
/** moves trimmed from a stored policy were below ~1% */
const UNLISTED = 0.003;

/**
 * Trickiness of position P for the side to move. `played` (optional): { uci, eval } — the move actually played and
 * the eval it led to (one more known move). Returns null without human data, else
 * { t (0–100), hold: [uci…] (the moves that hold), pHold (how often players at this level play one of them),
 *   stake (average win% lost by the other moves people play), best (win% with best play) }.
 */
export function trickiness(P, fen, played = null) {
  if (!P || !P.h || !P.h.p || !P.lines || !P.lines.length) return null;
  const side = fen.split(' ')[1];
  const pol = P.h.p;
  const evals = new Map();
  for (const l of P.lines) if (l.pv && l.pv[0] && !evals.has(l.pv[0])) evals.set(l.pv[0], l.eval);
  for (const [u, e] of P.h.t || []) if (!evals.has(u)) evals.set(u, e);
  for (const [u, e] of (P.h.x && P.h.x.alt) || []) if (!evals.has(u)) evals.set(u, e);
  if (played && played.eval && !evals.has(played.uci)) evals.set(played.uci, played.eval);
  const best = winFor(P.lines[0].eval, side);
  const none = { t: 0, hold: [], pHold: 1, stake: 0, best };
  if (Object.keys(pol).length < 2) return none; // forced or nearly
  let pHold = 0, missP = 0, missLoss = 0;
  const hold = [];
  for (const [u, e] of evals) {
    const w = winFor(e, side), p = pol[u] ?? UNLISTED;
    if (w >= best - HOLD) { hold.push(u); pHold += p; } else { missP += p; missLoss += p * (best - w); }
  }
  if (hold.length > 2 || !missP) return { ...none, hold, pHold };
  const stake = missLoss / missP;
  // nothing left to hold on to when already lost; fully counts from about −1.5
  const alive = Math.max(0, Math.min(1, (best - 20) / 15));
  const t = 100 * Math.max(0, 1 - pHold) * Math.min(1, stake / FULL_STAKE) * alive;
  return { t: Math.round(t), hold, pHold: +pHold.toFixed(3), stake: +stake.toFixed(1), best: +best.toFixed(1) };
}

/** trickiness for every position of a game (index = position before move i; the last one is the final position) */
export function gameTrickiness(game, positions) {
  const fens = [game.startFen, ...game.moves.map((m) => m.after)];
  return positions.map((P, i) => {
    const m = game.moves[i];
    const Q = positions[i + 1];
    return trickiness(P, fens[i], m && Q ? { uci: m.uci, eval: Q.eval } : null);
  });
}

const sanOf = (fen, u) => { try { return new Chess(fen).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san; } catch { return null; } };
const orList = (xs) => (xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' or ' + xs[xs.length - 1]);
const pctText = (p) => (p < 0.01 ? 'less than 1% of the time' : `about ${Math.round(p * 100)}% of the time`);

/**
 * Sentences for a move's explanation. who(color) → { subj, Subj, poss, obj } (coach.js person). T0 / T1: trickiness
 * of the position before / after the move. ok: the move itself wasn't an error. Returns { text, kind } or null —
 * kind: 'set' (handed the opponent a tricky position), 'found' / 'missed' (faced one).
 */
export function trickyNote({ move, T0, T1, ok, who }) {
  const me = who(move.color), them = who(move.color === 'w' ? 'b' : 'w');
  const was = (x) => (x.subj === 'you' ? 'were' : 'was');
  const out = [], kinds = [];
  if (T0 && T0.t >= TRICKY && T0.hold.length) {
    const sans = T0.hold.map((u) => sanOf(move.before, u)).filter(Boolean);
    const one = sans.length === 1;
    const found = T0.hold.includes(move.uci);
    out.push(`${me.Subj} ${was(me)} in a tricky position: only ${orList(sans)} held, and players at ${me.poss} level find ${one ? 'it' : 'one of them'} ${pctText(T0.pHold)}` +
      (found ? ` — ${me.subj} found ${one ? 'it' : 'one'}.` : `. ${move.san} wasn't ${one ? 'it' : 'one of them'}.`));
    kinds.push(found ? 'found' : 'missed');
  }
  if (ok && T1 && T1.t >= TRICKY && T1.hold.length) {
    const sans = T1.hold.map((u) => sanOf(move.after, u)).filter(Boolean);
    const one = sans.length === 1;
    out.push(`${me.Subj} put ${them.obj} in a tricky position: only ${orList(sans)} hold${one ? 's' : ''} for ${them.obj}, and players at ${them.poss} level find ${one ? 'it' : 'one of them'} ${pctText(T1.pHold)}.`);
    kinds.push('set');
  }
  return out.length ? { text: out.join(' '), kind: kinds.join('+') } : null;
}
