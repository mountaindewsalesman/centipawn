// Is a move a real piece sacrifice (the board-level half of Brilliant; the numbers are in labels.js)? What counts as one
// follows chess.com's published description, community reverse-engineering of Game Review (WintrChess, GPL-3.0;
// Freechess, CC BY-NC-SA — used as references only, nothing copied) and our own rule cases (tests/classify.mjs).
import { Chess } from '../vendor/chess.js';
import { parseFen, applyUci, material, inCheck, hangingPieces, see, sqIdx, VAL } from './tactics.js';
import { winFor } from './evals.js';

const isMateFor = (e, color) => e && e.mate !== undefined && e.mate !== 0 && (e.mate > 0) === (color === 'w');

/** best win % among the engine lines that don't start with `uci` (what the mover had instead) */
export function alternativeWin(P, uci, color) {
  let w = null;
  for (const l of P.lines || []) if (l.pv && l.pv[0] !== uci) w = Math.max(w ?? -1, winFor(l.eval, color));
  return w;
}

/**
 * Is the material offered by the move really given up? Follows the engine's main line after the move: if the
 * opponent takes the offered piece and the mover wins the material back (to within a pawn) within the next three
 * plies, it's a combination that regains material — a pseudo-sacrifice (the fork trick, Bxf7+ … Nxe4), not a
 * sacrifice. Lines that end in mate always count as a real sacrifice. Returns { real, why }.
 */
export function sacrificeIsReal(fen, uci, pv, color, sacSq, mateLine) {
  if (mateLine) return { real: true, why: 'mating line' };
  if (!pv || !pv.length) return { real: true, why: 'no line' };
  const bal = (b) => { const m = material(b); return color === 'w' ? m.w - m.b : m.b - m.w; };
  let b = parseFen(fen).sq;
  const base = bal(b);
  b = applyUci(b, uci);
  const reply = pv[0];
  const sq = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].indexOf(reply[2]) + (+reply[3] - 1) * 8;
  if (sq !== sacSq) return { real: true, why: 'declined' };
  b = applyUci(b, reply);
  for (let k = 1; k <= 3 && k < pv.length; k++) {
    // winning it back by promoting is the point of the sacrifice (clearing the way for a pawn), not a trade
    if (pv[k].length > 4) return { real: true, why: 'promotes' };
    b = applyUci(b, pv[k]);
    if (bal(b) >= base - 1) return { real: false, why: `material regained ${k} pl${k === 1 ? 'y' : 'ies'} later` };
  }
  return { real: true, why: 'material stays down' };
}

// ---------------------------------------------------------------- won straight back?

const balOf = (c, color) => {
  let v = 0;
  for (const row of c.board()) for (const p of row) if (p && p.type !== 'k') v += (p.color === color ? 1 : -1) * VAL[p.type];
  return v;
};

/** mover's forcing tries: captures, checks, and moves that leave an enemy piece (or two) en prise */
function forcingMoves(c) {
  const out = [];
  const me = c.turn(), them = me === 'w' ? 'b' : 'w';
  for (const m of c.moves({ verbose: true })) {
    if (m.captured || m.san.includes('+') || m.promotion) { out.push(m); continue; }
    c.move(m);
    const h = hangingPieces(parseFen(c.fen()).sq, them);
    c.undo();
    if (h.length >= 2 || (h[0] && h[0].loss >= 3)) out.push(m);
  }
  return out;
}

/** mover to move, last ply of the search: the best single capture, counting the exchange on that square */
function leafValue(c, color) {
  const stand = balOf(c, color);
  let best = stand;
  for (const m of c.moves({ verbose: true })) {
    if (!m.captured) continue;
    c.move(m);
    if (c.isCheckmate()) { c.undo(); return 1000; }
    const back = Math.max(0, see(parseFen(c.fen()).sq, sqIdx(m.to), color === 'w' ? 'b' : 'w'));
    c.undo();
    best = Math.max(best, stand + VAL[m.captured] - back);
  }
  return best;
}

/** tiny material-only search from the mover's side: forcing move, any reply, best capture */
function forcingValue(c, color) {
  let best = balOf(c, color);
  for (const m of forcingMoves(c)) {
    c.move(m);
    let worst = Infinity;
    if (c.isCheckmate()) worst = 1000;
    else {
      for (const r of c.moves({ verbose: true })) {
        c.move(r);
        worst = Math.min(worst, c.isCheckmate() ? -1000 : leafValue(c, color));
        c.undo();
        if (worst <= best) break;
      }
      if (worst === Infinity) worst = 0; // stalemate
    }
    c.undo();
    best = Math.max(best, worst);
  }
  return best;
}

/**
 * A capture that leaves the capturing piece (or another) en prise, where taking it simply loses the material back
 * to a short forcing sequence (the fork trick …Nxe4 Nxe4 d5; Bxf7+ Kxf7 Nxe5+), is a pseudo-sacrifice: true if
 * every way of taking the offered piece lets the mover regain the material (to within a pawn) within three plies.
 */
export function wonStraightBack(fen, uci, color, sacSq) {
  const c = new Chess(fen);
  const before = balOf(c, color);
  try { c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return false; }
  const takes = c.moves({ verbose: true }).filter((m) => m.captured && sqIdx(m.to) === sacSq);
  if (!takes.length) return false;
  for (const t of takes) {
    c.move(t);
    const v = forcingValue(c, color);
    c.undo();
    if (v < before - 1) return false;
  }
  return true;
}

/**
 * Does the move give up a piece for real? ctx: { fen, uci, color, P, Q, motifs } (P / Q = engine data before / after
 * the move). Returns { ok, why, none } (none: nothing is offered at all).
 */
export function sacrificeCheck({ fen, uci, color, P, Q, motifs }) {
  const no = (why) => ({ ok: false, why });
  if (!motifs || !motifs.sacrifice) return { ok: false, why: 'no sacrifice', none: true };
  if (Q && Q.eval && Q.eval.mate === 0) return no('checkmate itself');
  if (inCheck(parseFen(fen).sq, color)) return no('escaping check');
  // A capture that leaves a piece en prise is usually a trade offer or a combination that wins the material
  // straight back (the fork trick …Nxe4 Nxe4 d5, Bxf7+ Kxf7 Nxe4) — only a real sacrifice if the material stays
  // given up. (A quiet move that offers a piece — a deflection, Greek gift, interference — is a sacrifice even
  // when the tactic that follows regains material: that is the point of it.)
  let s = { real: true, why: 'quiet offer' };
  if (motifs.captured) {
    // the line after the move: the engine's own main line when it chose this move, else the search after it
    const top = P.lines && P.lines[0];
    const pv = top && top.pv[0] === uci ? top.pv.slice(1) : Q && Q.lines && Q.lines[0] ? Q.lines[0].pv : null;
    const mateLine = isMateFor(Q && Q.eval, color) || (top && top.pv[0] === uci && isMateFor(top.eval, color));
    s = sacrificeIsReal(fen, uci, pv, color, motifs.sacrifice.sq, mateLine);
    if (!s.real) return no('pseudo-sacrifice: ' + s.why);
    if (!mateLine && wonStraightBack(fen, uci, color, motifs.sacrifice.sq)) return no('pseudo-sacrifice: won straight back if taken');
  }
  return { ok: true, why: 'sacrifice (' + s.why + ')' };
}
