// Opening courses: reads the hand-written lines in courses-data.js into a tree of positions the trainer can walk.
//
// A line is written like a PGN: moves with {comments}. A line that starts later than move 1 ("5...Bf5 6.Ng3 …")
// shares the moves before it with an earlier line of the course: the first one, or the one whose name is `of`.
// A move written with a "!" is a deliberate sacrifice or gamble: it may cost something by the engine.
// Comments after your moves say why you play them; comments after the opponent's say what they are up to.
import { Chess } from '../vendor/chess.js';
import { epd } from './openings.js';
import { COURSES } from './courses-data.js';

export const START = new Chess().fen();
const TOKEN = /\{([^}]*)\}|(\d+)(\.{1,3})|([^\s{}.]+)/g;

/** "1.e4 {why} e5" -> { ply, moves: [{ san, note }] }; ply = how many half-moves come before the text */
export function parseLine(text) {
  const moves = [];
  let ply = null;
  for (const m of text.matchAll(TOKEN)) {
    if (m[1] !== undefined) { if (moves.length) moves[moves.length - 1].note = m[1].replace(/\s+/g, ' ').trim(); }
    else if (m[2]) { if (ply === null) ply = (+m[2] - 1) * 2 + (m[3].length > 1 ? 1 : 0); }
    else moves.push({ san: m[4].replace(/[?!]+$/, ''), gift: m[4].endsWith('!'), note: '' });
  }
  return { ply: ply || 0, moves };
}

/** a course with its lines played out: line.moves = [{ san, uci, before, after, color, note, mine }] */
export function buildCourse(def) {
  const lines = [];
  for (const l of def.lines) {
    const { ply, moves } = parseLine(l.text);
    const from = l.of ? lines.find((x) => x.name === l.of) : lines[0];
    const base = ply && from ? from.moves.slice(0, ply) : [];
    if (base.length !== ply) throw new Error(`${def.id} / ${l.name}: starts at half-move ${ply}, but the line before it is shorter`);
    const c = new Chess(base.length ? base[base.length - 1].after : START);
    const out = base.slice();
    for (const m of moves) {
      let r;
      try { r = c.move(m.san); } catch { throw new Error(`${def.id} / ${l.name}: illegal move ${m.san} after ${out.map((x) => x.san).join(' ')}`); }
      out.push({ san: r.san, uci: r.lan, from: r.from, to: r.to, before: r.before, after: r.after, color: r.color, piece: r.piece, captured: r.captured, note: m.note, gift: m.gift, mine: r.color === def.side });
    }
    lines.push({ ...l, key: `${def.id}:${l.name}`, base: ply, moves: out });
  }
  return { ...def, lines, tree: treeOf(lines) };
}

/** every position of the course -> the moves played from it: Map(epd -> [move]) */
export function treeOf(lines) {
  const tree = new Map();
  for (const l of lines) for (const m of l.moves) {
    const k = epd(m.before);
    if (!tree.has(k)) tree.set(k, []);
    const at = tree.get(k), same = at.find((x) => x.uci === m.uci);
    if (!same) at.push({ ...m });
    else if (!same.note && m.note) same.note = m.note;
  }
  return tree;
}

const built = new Map();
export function course(id) {
  if (!built.has(id)) { const d = COURSES.find((c) => c.id === id); built.set(id, d ? buildCourse(d) : null); }
  return built.get(id);
}
export { COURSES };

/** a move's explanation, or the one another course gives for the same move from the same side */
let shared = null;
export function noteOf(m) {
  if (m.note) return m.note;
  if (!shared) {
    shared = new Map();
    for (const d of COURSES) for (const l of course(d.id).lines) for (const x of l.moves) if (x.note) { const k = `${epd(x.before)}${x.uci}${x.mine}`; if (!shared.has(k)) shared.set(k, x.note); }
  }
  return shared.get(`${epd(m.before)}${m.uci}${m.mine}`) || '';
}

/** the moves up to the position that shows what a course is about (`pos` half-moves into its first line) */
export const keyMoves = (c) => c.lines[0].moves.slice(0, c.pos);
