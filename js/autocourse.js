// A course for any named opening: its defining moves, continued with what strong Lichess players choose and what
// opponents really answer (data/explorer.bin.gz). The hand-written courses explain more; this covers everything else.
import { Chess } from '../vendor/chess.js';
import { treeOf } from './courses.js';
import { openingAt } from './openings.js';
import { explorerMoves, scoreFor } from './explorer.js';
import { familyOf } from './families.js';

const STRONG = 3;           // band used for "what to play": 2200+, falling back to everyone
const ENOUGH = 30;          // games needed to trust a band
const WIDTH = [3, 2, 1, 1]; // how many replies to prepare for at each of the opponent's turns
const MAX_LINES = 8, MAX_PLIES = 10;

const rowsFor = (fen) => {
  for (const band of [STRONG, STRONG - 1, 'all']) { const r = explorerMoves(fen, band); if (r && r.total >= (band === 'all' ? 6 : ENOUGH)) return r; }
  return null;
};

/** the move to teach: popular among strong players and scoring well */
function pickMine(rows, turn) {
  return rows.filter((r) => r.pct >= Math.max(10, rows[0].pct * 0.3)).sort((a, b) => (b.pct + 1.5 * scoreFor(b, turn)) - (a.pct + 1.5 * scoreFor(a, turn)))[0] || rows[0];
}

/** a plain reason for a move, from what it does on the board */
function reason(m, c) {
  if (c.isCheckmate()) return 'Mate.';
  if (m.san.startsWith('O-O')) return 'Gets the king to safety and brings the rook into play.';
  const bits = [];
  if (c.inCheck()) bits.push('gives check');
  if (m.captured) bits.push(`takes on ${m.to}`);
  const foes = c.moves({ verbose: true }); // the opponent's moves now, to see what they could take
  if (!bits.length && 'nb'.includes(m.piece) && '18'.includes(m.from[1])) bits.push(`develops the ${m.piece === 'n' ? 'knight' : 'bishop'}`);
  if (!bits.length && m.piece === 'p' && 'cdef'.includes(m.to[0]) && '45'.includes(m.to[1])) bits.push('fights for the center');
  if (!bits.length && foes.length < 20) bits.push('takes squares away from the opponent');
  if (!bits.length) return '';
  const s = bits.join(' and ');
  return s[0].toUpperCase() + s.slice(1) + '.';
}

const nameNote = (fen, shown) => { const o = openingAt(fen); if (!o || shown.has(o[1])) return ''; shown.add(o[1]); return `This is the ${o[1]}.`; };

/** entry = { eco, name, san } from loadLines(); side = the color to learn. Needs loadExplorer() first. */
export function autoCourse(entry, side) {
  const c = new Chess(), shown = new Set(), stem = [];
  const push = (list, san, extra) => {
    const m = c.move(san);
    const note = [nameNote(m.after, shown), reason(m, c), extra].filter(Boolean).join(' ');
    list.push({ san: m.san, uci: m.lan, from: m.from, to: m.to, before: m.before, after: m.after, color: m.color, piece: m.piece, captured: m.captured, note, mine: m.color === side });
  };
  for (const s of entry.san) push(stem, s);
  const lines = [];
  const walk = (moves, theirs, label) => {
    const fen = c.fen(), turn = c.turn();
    const rows = lines.length < MAX_LINES && moves.length - stem.length < MAX_PLIES && !c.isGameOver() ? rowsFor(fen) : null;
    if (!rows) {
      let end = moves.slice();
      while (end.length && !end[end.length - 1].mine) end = end.slice(0, -1); // a line ends with your move
      if (end.length && !lines.some((l) => l.moves.map((m) => m.uci).join().startsWith(end.map((m) => m.uci).join()))) lines.push({ name: label || 'Main line', moves: end });
      return;
    }
    const pick = turn === side ? [pickMine(rows, turn)] : rows.filter((r, i) => i === 0 || r.pct >= 10).slice(0, WIDTH[Math.min(theirs, WIDTH.length - 1)]);
    for (const r of pick) {
      const list = moves.slice();
      push(list, r.san, turn === side
        ? `Strong players choose it ${Math.round(r.pct)}% of the time and score ${Math.round(scoreFor(r, turn))}%.`
        : r === rows[0] ? `The most common answer (${Math.round(r.pct)}%).` : `Played ${Math.round(r.pct)}% of the time.`);
      const no = `${Math.ceil(list.length / 2)}${turn === 'w' ? '.' : '...'}${r.san}`;
      const o = openingAt(c.fen());
      walk(list, theirs + (turn !== side), turn !== side && pick.length > 1 ? (o && o[1] !== entry.name && o[1].length < 60 ? `${o[1].replace(/^.*?: /, '')} (${no})` : [label, no].filter(Boolean).join(' ')) : label);
      c.undo();
    }
  };
  walk(stem, 0, '');
  if (!lines.length) return null;
  const id = `x:${side}:${entry.name}`, f = familyOf(entry.name);
  lines.forEach((l, i) => {
    let base = 0;
    if (i) for (const o of lines.slice(0, i)) { let k = 0; while (o.moves[k] && l.moves[k] && o.moves[k].uci === l.moves[k].uci) k++; base = Math.max(base, k); }
    l.base = base;
    l.key = `x:${side}:${l.moves.map((m) => m.uci).join('')}`;
  });
  return {
    id, auto: true, eco: entry.eco, name: entry.name, side, group: 'auto', pos: stem.length,
    blurb: '', goals: f ? [f[side === 'w' ? 1 : 2]] : ['Develop, castle, and fight for the center.'],
    theirs: f ? f[side === 'w' ? 2 : 1] : '', plan: [], watch: [], lines, tree: treeOf(lines),
  };
}
