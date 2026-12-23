// Openings page: learn what an opening is about, drill its lines from memory, then play the middlegame against Maia.
//  - library: hand-written courses (js/courses-*.js), and every other named opening built from data (js/autocourse.js)
//  - learn: walks through a line and asks you what to play against each idea; every move is explained
//  - drill: the same lines from memory, weak ones more often; three clean runs in a row = mastered
//  - play: carry on from the end of a line against Maia; your moves are graded, and after 12 of them you see
//    whether you came out of the opening with an advantage
import { Chess } from '../vendor/chess.js';
import { S, $, $$, esc, toast, saveSettings, playMoveSound } from './state.js';
import { Board } from './board.js';
import { Store } from './storage.js';
import { COURSES, START, course, keyMoves, noteOf } from './courses.js';
import { epd, loadLines, lineByName, searchOpenings, norm, hasWords, asMoves, startsWithMoves } from './openings.js';
import { loadExplorer, explorerMoves, BAND_LABELS } from './explorer.js';
import { evalPosition, openLine } from './review.js';
import { judgeMove, terminalEval } from './analyzer.js';
import { winFor, formatEval } from './evals.js';
import { badgeSvg, CLASSES } from './classes.js';
import { renderComment, bindLinks } from './lineviewer.js';
import { LEVELS, levelKey, opponentMove } from './endgames.js';
import { maiaHistory, warmMaia } from './maia.js';

const DEPTH = 14;
const PLAY_MOVES = 12;
const MASTERED = 3; // clean runs in a row
const GROUPS = [['classic', 'Openings', 'Sound openings to build a repertoire on'], ['gambit', 'Gambits', 'Give a pawn or a piece and make them suffer'], ['attack', 'Attacks and traps', 'Patterns that win games on their own']];
const LEVEL = ['', 'Easy to learn', 'Some theory', 'A lot of theory'];

let board = null;
let progress = null; // line key -> { course, seen, streak, runs, miss, at }
/** mode: null (library) | 'course' | 'learn' | 'drill' | 'play'; hist = the moves on the board; view = index into it, or null for the latest */
const T = { mode: null, course: null, hist: [], view: null, timers: [], q: '', side: 'all', token: 0 };

const later = (ms, fn) => { const k = T.token; T.timers.push(setTimeout(() => { if (T.token === k) fn(); }, ms)); };
const stopAll = () => { T.token++; T.timers.forEach(clearTimeout); T.timers = []; };
const visible = () => !$('#view-openings').classList.contains('hidden');
const sideName = (s) => (s === 'w' ? 'White' : 'Black');
const linkTo = (id) => '#/openings/' + encodeURIComponent(id);
const no = (m) => { const f = m.before.split(' '); return `${f[5]}${f[1] === 'w' ? '.' : '...'}${m.san}`; };

// ---------------------------------------------------------------- progress

async function loadProgress() { if (!progress) progress = (await Store.get('openingProgress')) || {}; return progress; }
const prog = (l) => progress[l.key] || {};
const mastered = (l) => (prog(l).streak || 0) >= MASTERED;
function record(c, l, patch) {
  progress[l.key] = { ...prog(l), course: c.id, seen: true, at: Date.now(), ...patch };
  Store.set('openingProgress', progress);
}
const tally = (c) => ({ seen: c.lines.filter((l) => prog(l).seen).length, done: c.lines.filter(mastered).length, all: c.lines.length });

/** a course by id: hand-written, or "x:<side>:<opening name>" for one built from data; null if there is none */
const autos = new Map();
async function getCourse(id) {
  const m = /^x:([wb]):(.+)$/.exec(id);
  if (!m) return course(id);
  if (!autos.has(id)) {
    const [{ autoCourse }] = await Promise.all([import('./autocourse.js'), loadLines(), loadExplorer()]);
    const entry = lineByName(m[2]);
    autos.set(id, entry ? autoCourse(entry, m[1]) : null);
  }
  return autos.get(id);
}
/** the page of a named opening, from the side that chose it */
export const openingLink = (o) => linkTo(`x:${o.ply % 2 ? 'w' : 'b'}:${o.name}`);

/** the hand-written course that covers these positions best: { id, name } (used by the Analysis board) */
let byPos = null;
export function courseFor(fens) {
  if (!byPos) {
    byPos = new Map();
    // a position belongs to the courses it is specific to: only positions from the key position on count
    for (const d of COURSES) { const c = course(d.id); for (const l of c.lines) l.moves.slice(Math.min(c.pos, l.moves.length) - 1).forEach((m) => { const k = epd(m.after); if (!byPos.has(k)) byPos.set(k, c); }); }
  }
  for (let i = fens.length - 1; i > 0; i--) { const c = byPos.get(epd(fens[i])); if (c) return c; }
  return null;
}

// ---------------------------------------------------------------- init, routing

export function initTrainer() {
  board = new Board($('#opBoard'), {
    onMove: (f, t, p) => { if (T.mode === 'play') playMove(f, t, p); else answer(f, t, p); },
    legalDests: (sq) => {
      if (T.view != null || !(T.state === 'ask' || T.state === 'yours')) return [];
      try { return new Chess(fenNow()).moves({ square: sq, verbose: true }).map((m) => m.to); } catch { return []; }
    },
    turnColor: () => (T.course ? T.course.side : 'w'),
  });
  $$('#opSession [data-on]').forEach((b) => b.addEventListener('click', () => nav(b.dataset.on)));
  $('#opBack').addEventListener('click', () => {
    if (T.mode === 'course' || !T.course || T.mixed) location.hash = '#/openings';
    else showCourse(T.course);
  });
  document.addEventListener('keydown', (e) => {
    if (!visible() || !T.mode || (e.target.closest && e.target.closest('input, textarea, select, dialog'))) return;
    const map = { ArrowLeft: 'prev', ArrowRight: 'next', ArrowUp: 'start', ArrowDown: 'end', f: 'flip', F: 'flip' };
    if (map[e.key]) { e.preventDefault(); nav(map[e.key]); } else if (e.key === 'Enter' && !(e.target.closest && e.target.closest('button, a'))) $('#opBody .btn.primary')?.click();
  });
}

export async function showTrainer(id) {
  await loadProgress();
  if (!id) {
    stopAll();
    T.mode = null; T.course = null;
    $('#opSession').classList.add('hidden'); $('#opHome').classList.remove('hidden');
    renderHome();
    loadLines(); loadExplorer();
    return;
  }
  if (T.course && T.course.id === id && T.mode) return; // (coming back from another tab)
  const c = await getCourse(id);
  if (!c) { toast('No course for that opening.'); location.hash = '#/openings'; return; }
  if (!location.hash.startsWith('#/openings/')) return; // left while it was loading
  showCourse(c);
}

// ---------------------------------------------------------------- library

/** a small still board as one SVG */
export function miniBoard(fen, side = 'w', last = null) {
  let out = '';
  const at = (f, r) => (side === 'w' ? [f, r] : [7 - f, 7 - r]); // f = 0..7 (a–h), r = 0..7 from the 8th rank
  for (let i = 0; i < 64; i++) if ((i + (i >> 3)) % 2) out += `M${(i % 8) * 40} ${(i >> 3) * 40}h40v40h-40z`;
  out = `<rect width="320" height="320" class="mb-l"/><path d="${out}" class="mb-d"/>`;
  if (last) for (const s of [last.from, last.to]) { const [x, y] = at(s.charCodeAt(0) - 97, 8 - s[1]); out += `<rect x="${x * 40}" y="${y * 40}" width="40" height="40" class="mb-h"/>`; }
  fen.split(' ')[0].split('/').forEach((row, r) => {
    let f = 0;
    for (const ch of row) {
      if (ch > '0' && ch < '9') { f += +ch; continue; }
      const [x, y] = at(f++, r);
      out += `<use href="assets/pieces.svg#${ch < 'a' ? 'w' : 'b'}${ch.toLowerCase()}" transform="translate(${x * 40} ${y * 40})"/>`;
    }
  });
  return `<svg class="mini-board" viewBox="0 0 320 320" aria-hidden="true">${out}</svg>`;
}

const keyFen = (c) => { const k = keyMoves(c); return k.length ? k[k.length - 1] : null; };

function card(c) {
  const k = keyFen(c), t = tally(c);
  return `<a class="op-card" href="${linkTo(c.id)}">${miniBoard(k ? k.after : START, c.side, k)}
    <span class="op-card-b"><b class="op-card-t">${esc(c.name)}</b>
      <span class="op-card-m"><span class="pc ${c.side}"></span>${sideName(c.side)}${c.level ? ` · ${LEVEL[c.level]}` : ''}</span>
      <span class="op-card-d">${esc(c.blurb || c.goals[0])}</span>
      <span class="op-prog" title="${t.done} of ${t.all} lines mastered, ${t.seen} learned"><i class="seen" style="width:${(t.seen / t.all) * 100}%"></i><i class="done" style="width:${(t.done / t.all) * 100}%"></i></span>
      <span class="op-card-m">${t.seen ? `${t.done} of ${t.all} lines mastered` : `${t.all} lines`}</span></span></a>`;
}

function renderHome() {
  const learned = Object.values(progress).filter((p) => p.seen).length;
  $('#opHome').innerHTML = `<div class="op-top">
      <input id="opSearch" type="search" class="grow" placeholder="Search any opening by name, ECO code or moves (e4 c6 d4)…" value="${esc(T.q)}" autocomplete="off" spellcheck="false">
      <div class="seg" id="opSide"><button data-v="all">Both colors</button><button data-v="w">As White</button><button data-v="b">As Black</button></div>
      ${learned ? `<button class="btn primary" id="opDrillAll" title="Mixed drill of every line you've learned, weak ones first">Drill what I've learned (${learned})</button>` : ''}
    </div><div id="opList"></div>`;
  $('#opSearch').addEventListener('input', (e) => { T.q = e.target.value; renderList(); });
  $('#opSide').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { T.side = b.dataset.v; renderList(); } });
  $('#opDrillAll')?.addEventListener('click', drillAll);
  renderList();
}

function renderList() {
  $$('#opSide button').forEach((b) => b.classList.toggle('on', b.dataset.v === T.side));
  const mv = asMoves(T.q), words = norm(T.q).split(' ').filter(Boolean), q = mv || words.length;
  const all = COURSES.map((d) => course(d.id)).filter((c) => (T.side === 'all' || c.side === T.side)
    && (!q || (mv ? c.lines.some((l) => startsWithMoves(l.moves.map((m) => m.san), mv)) : hasWords(norm(`${c.name} ${c.blurb} ${c.lines.map((l) => l.name).join(' ')}`), words))));
  const section = (title, sub, cards) => (cards.length ? `<h2 class="op-h">${title} <span class="muted small">${sub}</span></h2><div class="op-cards">${cards.map(card).join('')}</div>` : '');
  const box = $('#opList');
  if (!q) {
    const going = all.filter((c) => { const t = tally(c); return t.seen && t.done < t.all; }).slice(0, 4);
    box.innerHTML = section('Continue', '', going) + GROUPS.map(([g, title, sub]) => section(title, sub, all.filter((c) => c.group === g))).join('');
    return;
  }
  box.innerHTML = section('Courses', '', all) + '<div id="opNamed"></div>';
  const asked = T.q;
  loadLines().then(() => {
    const el = $('#opNamed');
    if (!el || T.q !== asked) return;
    const hits = searchOpenings(T.q, 40);
    el.innerHTML = hits.length ? `<h2 class="op-h">All openings <span class="muted small">lines built from what strong players choose on Lichess</span></h2><div class="op-named">${hits.map((l) => {
      const s = T.side !== 'all' ? T.side : l.san.length % 2 ? 'w' : 'b';
      return `<a href="${linkTo(`x:${s}:${l.name}`)}"><span class="eco">${l.eco}</span><b>${esc(l.name)}</b><span class="muted">${esc(numbered(l.san))}</span></a>`;
    }).join('')}</div>` : all.length ? '' : '<p class="muted op-none">Nothing matches that search.</p>';
  });
}
const numbered = (san) => san.map((s, i) => (i % 2 ? s : `${i / 2 + 1}.${s}`)).join(' ');

// ---------------------------------------------------------------- the board and stepping through the moves

const startFen = () => START;
const last = () => T.hist[T.hist.length - 1] || null;
const fenNow = () => (last() ? last().after : startFen());

/** show the latest position, or an earlier one when stepping back */
function draw(animate = true) {
  const i = T.view ?? T.hist.length, m = i > 0 ? T.hist[i - 1] : null, fen = m ? m.after : startFen();
  board.setPosition(fen, { animate });
  board.setLastMove(m ? { from: m.from, to: m.to } : null);
  const c = new Chess(fen);
  let k = null;
  if (c.inCheck()) for (const row of c.board()) for (const p of row) if (p && p.type === 'k' && p.color === c.turn()) k = p.square;
  board.setCheck(k);
  board.setBadge(T.mode === 'play' && m && m.cls ? { sq: m.to, cls: m.cls } : null);
  if (T.view != null) { board.setArrows([]); board.setCircles([]); }
}

function nav(what) {
  if (what === 'flip') { board.flip(); return; }
  const n = T.hist.length, i = T.view ?? n;
  const to = { prev: i - 1, next: i + 1, start: 0, end: n }[what];
  if (to < 0 || to > n || to === i) return;
  T.view = to === n ? null : to;
  if (T.mode === 'course') T.view = to; // (the whole line is on show: any point of it is fine)
  draw();
  if (to > 0 && what !== 'start') playMoveSound(T.hist[to - 1]);
  render();
}

function enter(mode, c) {
  stopAll();
  T.mode = mode; T.course = c; T.view = null; T.state = null;
  $('#opHome').classList.add('hidden'); $('#opSession').classList.remove('hidden');
  window.scrollTo(0, 0); // (on a phone the buttons are below the board)
  board.setOrientation(c.side);
  board.setArrows([]); board.setCircles([]); board.setBadge(null);
  $('#opBack').textContent = mode === 'course' || T.mixed ? '← All openings' : '← Overview';
}

function render() {
  const c = T.course;
  if (!c) return;
  $('#opName').textContent = c.name;
  $('#opSub').innerHTML = `${T.mode === 'learn' ? 'Learn' : T.mode === 'drill' ? 'Drill' : T.mode === 'play' ? 'Play it out' : c.auto ? esc(c.eco) : LEVEL[c.level]} · you are ${sideName(c.side)}`;
  const i = T.view ?? T.hist.length;
  $('#opNavInfo').textContent = T.view != null && T.mode !== 'course' ? 'Looking back: → returns to the position' : i ? no(T.hist[i - 1]) : '';
  ({ course: renderCourse, learn: renderLine, drill: renderLine, play: renderPlay })[T.mode]();
}

/** the moves so far, clickable */
function moveStrip() {
  if (!T.hist.length) return '';
  const i = T.view ?? T.hist.length;
  return `<div class="op-moves">${T.hist.map((m, k) => `<span>${m.color === 'w' ? `<span class="n">${m.before.split(' ')[5]}.</span>` : ''}<button data-at="${k + 1}" class="${k + 1 === i ? 'on' : ''}">${esc(m.san)}</button></span>`).join('')}</div>`;
}
function bindStrip(body) {
  $$('[data-at]', body).forEach((b) => b.addEventListener('click', () => { const k = +b.dataset.at; T.view = k === T.hist.length && T.mode !== 'course' ? null : k; draw(); render(); }));
}
const noteBox = (m, mine) => (m ? `<div class="op-note ${mine ? 'mine' : 'theirs'}"><b>${esc(no(m))}</b> ${esc(noteOf(m))}</div>` : '');

// ---------------------------------------------------------------- course page

function showCourse(c) {
  T.mixed = false;
  enter('course', c);
  if (location.hash !== linkTo(c.id)) history.replaceState(null, '', linkTo(c.id));
  T.openLine = null;
  T.hist = keyMoves(c); T.view = T.hist.length;
  draw(false);
  render();
}

const ul = (title, xs) => (xs && xs.length ? `<h3>${title}</h3><ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');

function renderCourse() {
  const c = T.course, t = tally(c), body = $('#opBody');
  const dot = (l) => { const p = prog(l); return `<span class="op-dots" title="${mastered(l) ? 'Mastered' : p.seen ? `${p.streak || 0} of ${MASTERED} clean runs` : 'Not learned yet'}">${Array.from({ length: MASTERED }, (_, i) => `<i class="${i < (p.streak || 0) ? 'on' : ''}"></i>`).join('')}</span>`; };
  const at = T.view > 0 ? T.hist[T.view - 1] : null;
  const y = body.scrollTop;
  body.innerHTML = `
    ${c.blurb ? `<p class="op-blurb">${esc(c.blurb)}</p>` : ''}
    <div class="pz-actions op-go">
      <button class="btn primary" data-go="learn">${t.seen && t.seen < t.all ? 'Continue learning' : t.seen ? 'Learn again' : 'Learn'}</button>
      <button class="btn" data-go="drill" title="From memory, without explanations until you've answered. Weak lines come up more often.">Drill</button>
      <button class="btn" data-go="play" title="Carry on from the end of a line against Maia and try to come out ahead">Play it out</button>
      ${c.auto ? `<span class="spacer"></span><button class="btn ghost" data-flip>Study as ${sideName(c.side === 'w' ? 'b' : 'w')}</button>` : ''}
    </div>
    <div class="op-about">
      ${ul(c.goals.length > 1 ? 'Your objectives' : `What ${sideName(c.side)} wants`, c.goals)}
      ${c.theirs ? ul(`What ${sideName(c.side === 'w' ? 'b' : 'w')} wants`, [c.theirs]) : ''}
      ${ul('In the middlegame', c.plan)}
      ${ul('Watch out for', c.watch)}
      <h3>How good is it?</h3>
      ${c.gamble ? `<p>${esc(c.gamble)}</p>` : ''}
      <div id="opSound"></div>
    </div>
    <h3 class="op-lh">Lines <span class="muted small">${t.done} of ${t.all} mastered</span></h3>
    <div class="op-lines">${c.lines.map((l, i) => `<div class="op-line ${T.openLine === i ? 'open' : ''}">
      <button class="op-line-h" data-l="${i}" aria-expanded="${T.openLine === i}">${dot(l)}<span>${esc(l.name)}</span>${l.trap ? '<span class="op-tag">trap</span>' : ''}</button>
      ${T.openLine === i ? `${moveStrip()}${at ? noteBox(at, at.mine) : ''}<div><button class="btn small-btn" data-one="${i}">Learn this line</button></div>` : ''}</div>`).join('')}</div>`;
  body.scrollTop = y;
  $$('[data-go]', body).forEach((b) => b.addEventListener('click', () => ({ learn: startLearn, drill: startDrill, play: startPlay })[b.dataset.go](c)));
  $('[data-flip]', body)?.addEventListener('click', () => { location.hash = linkTo(`x:${c.side === 'w' ? 'b' : 'w'}:${c.name}`); });
  $$('[data-l]', body).forEach((b) => b.addEventListener('click', () => {
    const i = +b.dataset.l;
    if (T.openLine === i) { T.openLine = null; T.hist = keyMoves(c); T.view = T.hist.length; } else {
      T.openLine = i; T.hist = c.lines[i].moves;
      T.view = Math.min(T.hist.length, i ? c.lines[i].base + 1 : c.pos);
    }
    draw(); render();
  }));
  $$('[data-one]', body).forEach((b) => b.addEventListener('click', () => startLearn(c, [c.lines[+b.dataset.one]])));
  bindStrip(body);
  soundness(c);
}

/** the engine's verdict and how the opening scores at each level, for the position that defines it */
function soundness(c) {
  const box = $('#opSound'), k = keyFen(c);
  if (!k) return;
  const fill = () => {
    if (!box.isConnected) return;
    const rows = BAND_LABELS.map((label, b) => { const r = explorerMoves(k.after, b); return r && r.total >= 20 ? { label, n: r.total, ...sum(r) } : null; }).filter(Boolean);
    box.innerHTML = `<p>Engine: ${c.ev ? `<b>${esc(evalWords(c.ev, c.side))}</b>` : '<span class="muted">thinking…</span>'} <span class="muted">after ${esc(no(k))}</span></p>
      ${rows.length ? `<table class="op-score"><tr><th>Lichess rating</th><th>${sideName(c.side)} scores</th><th>Games</th></tr>${rows.map((r) => { const s = c.side === 'w' ? r.w + r.d / 2 : r.l + r.d / 2; return `<tr><td>${r.label}</td><td><span class="op-bar"><i style="width:${s * 100}%"></i></span>${Math.round(s * 100)}%</td><td class="muted">${r.n.toLocaleString()}</td></tr>`; }).join('')}</table>` : ''}`;
  };
  const sum = (rows) => { const s = { w: 0, d: 0, l: 0 }; for (const r of rows) { s.w += r.w; s.d += r.d; s.l += r.l; } for (const x in s) s[x] /= rows.total; return s; };
  fill();
  loadExplorer().then(fill);
  if (!c.ev) evalPosition(k.after, START, keyMoves(c).map((m) => m.uci), 18).then((p) => { c.ev = p.eval; fill(); }).catch(() => {});
}
const forMe = (e, side) => (side === 'w' ? e : e.mate !== undefined ? { ...e, mate: -e.mate } : { ...e, cp: -e.cp });
function evalWords(e, side) {
  const v = formatEval(forMe(e, side)), w = winFor(e, side);
  return `${v} for ${sideName(side)}, ${w >= 85 ? 'winning' : w >= 65 ? 'clearly better' : w >= 54 ? 'a little better' : w > 46 ? 'about equal' : w > 35 ? 'a little worse' : w > 15 ? 'clearly worse' : 'losing'}`;
}

// ---------------------------------------------------------------- learn and drill

function startLearn(c, lines) {
  T.mixed = false;
  const fresh = c.lines.filter((l) => !prog(l).seen);
  enter('learn', c);
  T.queue = (lines || (fresh.length ? fresh : c.lines)).map((l) => ({ c, l }));
  T.qi = 0;
  startLine();
}

/** weighted: lines you keep missing come first, mastered ones only now and then */
function drillQueue(items) {
  const w = (it) => { const p = prog(it.l); return (1 / (1 + (p.streak || 0)) ** 2) * (1 + Math.min(3, p.miss || 0)); };
  return items.map((it) => ({ ...it, r: Math.random() ** (1 / w(it)) })).sort((a, b) => b.r - a.r);
}
function startDrill(c) {
  T.mixed = false;
  const seen = c.lines.filter((l) => prog(l).seen);
  enter('drill', c);
  T.queue = drillQueue((seen.length ? seen : c.lines).map((l) => ({ c, l })));
  T.qi = 0; T.known = new Set();
  startLine();
}
async function drillAll() {
  const ids = [...new Set(Object.values(progress).filter((p) => p.seen).map((p) => p.course))];
  const cs = (await Promise.all(ids.map((id) => getCourse(id).catch(() => null)))).filter(Boolean);
  const items = cs.flatMap((c) => c.lines.filter((l) => prog(l).seen).map((l) => ({ c, l })));
  if (!items.length || !visible()) return;
  T.mixed = true;
  T.queue = drillQueue(items);
  T.qi = 0; T.known = new Set();
  enter('drill', T.queue[0].c);
  startLine();
}

function startLine() {
  const { c, l } = T.queue[T.qi];
  stopAll();
  T.course = c; T.line = l; T.view = null;
  board.setOrientation(c.side);
  board.setArrows([]); board.setCircles([]); board.setBadge(null);
  T.miss = 0; T.tries = 0; T.hint = 0; T.hinted = false; T.msg = null;
  // learning a later line starts where it leaves the ones before; a drill starts from move 1
  T.i = T.mode === 'learn' && T.queue.length + T.qi > 1 && l.base < l.moves.length ? l.base : 0;
  T.from = T.i;
  T.hist = l.moves.slice(0, T.i);
  draw(false);
  step(450);
}

const answered = (m) => T.course.id + epd(m.before) + m.uci;

/** play the opponent's move, or ask for yours */
function step(wait = 750) {
  const m = T.line.moves[T.i];
  if (!m) { lineDone(); return; }
  // in a drill, moves you've already found in this session are played for you, so you get to the new part quickly
  const skip = m.mine && T.mode === 'drill' && T.known.has(answered(m)) && T.i < T.line.moves.length - 1 && T.i < T.line.base;
  if (m.mine && !skip) { T.state = 'ask'; T.tries = 0; T.hint = 0; render(); return; }
  T.state = 'reply';
  render();
  later(skip || T.i < T.line.base ? 260 : wait, () => { put(m); step(); });
}
function put(m) {
  T.hist = T.line.moves.slice(0, ++T.i); T.view = null;
  board.setArrows([]); board.setCircles([]);
  draw();
  playMoveSound(m);
}

async function answer(from, to, promotion) {
  if (T.state !== 'ask' || T.view != null) return false;
  const m = T.line.moves[T.i];
  let r;
  try { r = new Chess(m.before).move({ from, to, promotion: promotion || 'q' }); } catch { return false; }
  if (r.lan === m.uci || (new Chess(r.after).isCheckmate() && new Chess(m.after).isCheckmate())) {
    if (T.mode === 'drill') T.known.add(answered(m));
    T.msg = null;
    put(m);
    step(T.mode === 'learn' ? 1100 : 750);
    return true;
  }
  // not the course's move: put it back and say what's wrong with it
  T.state = 'check';
  const alt = (T.course.tree.get(epd(m.before)) || []).find((x) => x.uci === r.lan && x.mine);
  board.setPosition(r.after);
  T.msg = { san: no({ before: m.before, san: r.san }), kind: 'wait', text: 'Checking that move…' };
  render();
  const k = T.token, ucis = T.line.moves.slice(0, T.i).map((x) => x.uci);
  let msg = { kind: 'no', text: 'That isn\'t the move here.' };
  if (alt) msg = { kind: 'ok', text: 'That works too: another line of this course plays it. This line wants something else.' };
  else {
    try {
      const [P, Q] = await Promise.all([evalPosition(m.before, START, ucis, DEPTH), terminalEval(r.after) ? { eval: terminalEval(r.after), lines: [] } : evalPosition(r.after, START, ucis.concat(r.lan), DEPTH)]);
      const drop = winFor(P.eval, m.color) - winFor(Q.eval, m.color);
      const j = judgeMove(m.before, r.lan, P, Q, { userColor: m.color, noSpoiler: true });
      msg = drop < 4 ? { kind: 'ok', text: `${drop < 1.5 ? 'A good move too' : 'Playable'}, but not the one this line is about. Try again.` }
        : { kind: 'no', text: (m.gift ? String(j.comment || '').replace(/\s*There is a (better|stronger)[^.]*\.\s*$/, '') + ' This is the moment for the gambit.' : j.comment) || 'The engine doesn\'t like it.' };
    } catch { /* engine busy: keep the plain message */ }
  }
  if (T.token !== k) return true;
  if (msg.kind === 'no') { T.miss++; T.tries++; }
  T.msg = { ...T.msg, ...msg };
  T.state = 'ask';
  draw();
  if (T.tries >= 2) hint(); // twice wrong: show which piece
  render();
  return true;
}

function hint() {
  const m = T.line.moves[T.i];
  T.hint++;
  if (T.hint > 1) { board.setCircles([]); board.setArrows([{ from: m.from, to: m.to, color: '#3fae5b' }]); } else board.setCircles([{ sq: m.from, color: '#3fae5b' }]);
}

function lineDone() {
  const { c, l } = T.queue[T.qi];
  T.state = 'done';
  T.clean = T.miss === 0 && !T.hinted;
  if (T.mode === 'drill') { const p = prog(l); record(c, l, { streak: T.clean ? (p.streak || 0) + 1 : 0, runs: (p.runs || 0) + 1, miss: T.clean ? Math.max(0, (p.miss || 0) - 1) : (p.miss || 0) + 1 }); } else record(c, l, {});
  T.endEval = null;
  const end = last(), k = T.token;
  if (end && !new Chess(end.after).isGameOver()) evalPosition(end.after, START, T.hist.map((m) => m.uci), DEPTH).then((p) => { if (T.token === k && T.state === 'done') { T.endEval = p.eval; render(); } }).catch(() => {});
  render();
}

function renderLine() {
  const c = T.course, l = T.line, body = $('#opBody');
  const learn = T.mode === 'learn', done = T.state === 'done';
  const m = l.moves[T.i], lastMine = T.hist.filter((x) => x.mine).pop(), lastMove = last();
  const back = T.view != null && T.view > 0 ? T.hist[T.view - 1] : null;
  const total = l.moves.length - T.from, pct = ((T.i - T.from) / Math.max(1, total)) * 100;
  let main = '';
  if (back) main = noteBox(back, back.mine);
  else {
    // your last move and why, their answer and what it's after
    if (lastMine && T.i > T.from) main += noteBox(lastMine, true);
    if (lastMove && !lastMove.mine && (learn || done) && T.i >= T.from && T.state !== 'reply') main += noteBox(lastMove, false);
    else if (lastMove && !lastMove.mine && T.state !== 'reply') main += `<div class="op-note theirs"><b>${esc(no(lastMove))}</b></div>`;
    if (T.msg && !done) main += `<div class="op-msg ${T.msg.kind}"><b>${esc(T.msg.san)}</b> ${renderComment(T.msg.text.replace(/^\S+ is /, 'is '), esc)}</div>`;
    if (T.state === 'ask' || T.state === 'check') main += `<div class="pz-prompt"><b>${!T.i ? 'How do you start?' : lastMove && !lastMove.mine && noteOf(lastMove) && learn ? 'What do you do against this?' : 'Your move.'}</b></div>`;
    if (done) {
      const plan = c.plan.length ? c.plan : c.goals;
      main += `<div class="pz-status"><div class="result-ok">✓ ${T.mode === 'drill' ? (T.clean ? (mastered(l) ? 'Clean: this line is mastered' : `Clean: ${prog(l).streak} of ${MASTERED} in a row`) : 'Finished, with some help. This line will come up again soon') : 'Line learned'}.</div></div>
        ${T.endEval ? `<div>You come out ${esc(evalWords(T.endEval, c.side))}.</div>` : ''}
        ${plan.length && !new Chess(fenNow()).isGameOver() ? `<div class="op-about">${ul('From here', plan)}</div>` : ''}`;
    }
  }
  const more = T.qi + 1 < T.queue.length;
  body.innerHTML = `<div class="pz-count"><span><b>${esc(l.name)}</b>${l.trap ? ' <span class="op-tag">trap</span>' : ''}</span><span class="muted small">line ${T.qi + 1} of ${T.queue.length}</span></div>
    <div class="op-prog"><i class="done" style="width:${pct}%"></i></div>
    <div class="op-talk" aria-live="polite">${main}</div>
    <div class="pz-actions">
      ${T.state === 'ask' && T.view == null ? `<button class="btn" data-a="hint">${T.hint ? 'Show the move' : 'Hint'}</button>` : ''}
      ${T.view != null ? '<button class="btn primary" data-a="end">Back to the position</button>' : ''}
      ${done && T.view == null ? `${more ? '<button class="btn primary" data-a="next">Next line ▶</button>' : learn ? '<button class="btn primary" data-a="drill">Drill these lines</button>' : '<button class="btn primary" data-a="again">Keep drilling</button>'}
        ${new Chess(fenNow()).isGameOver() ? '' : '<button class="btn" data-a="play">Play on from here</button>'}<button class="btn ghost" data-a="repeat">Repeat</button>` : ''}
      ${!done && T.state === 'ask' && learn && T.view == null && more ? '<span class="spacer"></span><button class="btn ghost" data-a="next">Skip line</button>' : ''}
      ${T.mixed && !done ? `<span class="spacer"></span><a class="muted small" href="${linkTo(c.id)}">${esc(c.name)}</a>` : ''}
    </div>
    ${moveStrip()}`;
  $$('[data-a]', body).forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.a;
    if (a === 'hint') { hint(); T.hinted = true; if (T.mode === 'drill') T.miss++; render(); }
    else if (a === 'end') nav('end');
    else if (a === 'next') { T.qi++; startLine(); }
    else if (a === 'repeat') { T.known = new Set(); startLine(); }
    else if (a === 'drill') startDrill(c);
    else if (a === 'again') { if (T.mixed) drillAll(); else startDrill(c); }
    else if (a === 'play') startPlay(c, l);
  }));
  bindStrip(body); bindLinks(body);
}

// ---------------------------------------------------------------- play it out

const oppKey = () => levelKey(S.settings.practice && S.settings.practice.oppLevel, 'c1200');

function startPlay(c, line = null) {
  // from a line that leads to a real middlegame (not a trap that has already won), learned ones first
  const pool = c.lines.filter((l) => !l.trap && !new Chess(l.moves[l.moves.length - 1].after).isGameOver());
  const seen = pool.filter((l) => prog(l).seen), from = seen.length ? seen : pool.length ? pool : c.lines;
  const l = line || from[Math.floor(Math.random() * from.length)];
  T.mixed = false;
  enter('play', c);
  warmMaia();
  T.line = l; T.hist = l.moves.slice(); T.i = l.moves.length;
  T.startEval = null; T.endEval = null; T.bad = 0; T.back = 0;
  draw(false);
  const k = T.token;
  evalPosition(fenNow(), START, T.hist.map((m) => m.uci), DEPTH).then((p) => { if (T.token === k) { T.startEval = p.eval; render(); } }).catch(() => {});
  reply();
}
const played = () => T.hist.slice(T.i).filter((m) => m.color === T.course.side);

const move = (uci) => { const c = new Chess(fenNow()); const r = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); return { san: r.san, uci: r.lan, from: r.from, to: r.to, before: r.before, after: r.after, color: r.color, piece: r.piece, captured: r.captured, note: '', mine: r.color === T.course.side }; };

async function playMove(from, to, promotion) {
  if (T.state !== 'yours' || T.view != null) return;
  const before = fenNow(), ucis = T.hist.map((m) => m.uci);
  let m;
  try { m = move(from + to + (promotion || (new Chess(before).get(from)?.type === 'p' && /[18]$/.test(to) ? 'q' : ''))); } catch { return; }
  T.hist = T.hist.concat(m);
  T.state = 'grade';
  draw(); playMoveSound(m); render();
  const k = T.token;
  try {
    const [P, Q] = await Promise.all([evalPosition(before, START, ucis, DEPTH), terminalEval(m.after) ? { eval: terminalEval(m.after), lines: [] } : evalPosition(m.after, START, ucis.concat(m.uci), DEPTH)]);
    if (T.token !== k) return;
    const j = judgeMove(before, m.uci, P, Q, { userColor: m.color, noSpoiler: true });
    m.cls = j.cls; m.comment = j.comment; T.best = Q.lines[0] && Q.lines[0].pv[0];
  } catch { if (T.token !== k) return; }
  draw(false);
  if (new Chess(m.after).isGameOver()) { finish(); return; }
  if (['mistake', 'blunder', 'miss'].includes(m.cls)) { T.bad++; T.state = 'review'; render(); return; }
  if (m.cls === 'inaccuracy') T.bad++;
  if (played().length >= PLAY_MOVES) { finish(); return; }
  reply();
}

function takeBack() {
  stopAll();
  let h = T.hist.slice();
  while (h.length > T.i) { const m = h.pop(); if (m.mine) break; }
  T.hist = h; T.back++; T.view = null; T.state = 'yours';
  draw(); render();
}

function reply() {
  const fen = fenNow();
  if (fen.split(' ')[1] === T.course.side) { T.state = 'yours'; render(); return; }
  T.state = 'wait';
  render();
  const k = T.token, ucis = T.hist.map((m) => m.uci);
  later(400, async () => {
    let uci = await opponentMove(fen, oppKey(), { history: maiaHistory(START, ucis), rootFen: START, ucis }).catch(() => null);
    if (!uci) uci = (await evalPosition(fen, START, ucis, DEPTH).catch(() => null))?.lines[0]?.pv[0];
    if (T.token !== k || !uci) return;
    const m = move(uci);
    T.hist = T.hist.concat(m); T.view = null;
    draw(); playMoveSound(m);
    if (new Chess(m.after).isGameOver()) { finish(); return; }
    T.state = 'yours';
    evalPosition(m.after, START, ucis.concat(uci), DEPTH).catch(() => {}); // so grading your next move is quick
    render();
  });
}

function finish() {
  T.state = 'over';
  render();
  const k = T.token, fen = fenNow(), term = terminalEval(fen);
  Promise.resolve(term ? { eval: term } : evalPosition(fen, START, T.hist.map((m) => m.uci), DEPTH + 2)).then((p) => {
    if (T.token !== k) return;
    T.endEval = p.eval;
    render();
  }).catch(() => {});
}

function verdict() {
  const s = T.course.side, a = winFor(T.startEval || { cp: 0 }, s), b = winFor(T.endEval, s), ch = new Chess(fenNow());
  if (ch.isCheckmate()) return ch.turn() === s ? ['bad', 'You were checkmated.'] : ['ok', 'Checkmate: you won!'];
  if (ch.isGameOver()) return ['ok', 'The game ended in a draw.'];
  if (b >= 85) return ['ok', 'You came out of the opening with a winning position.'];
  if (b >= 60 || b >= a + 6) return ['ok', 'You came out of the opening with an advantage.'];
  if (b >= Math.min(45, a - 5)) return ['ok', 'You held your ground: the position is still playable.'];
  return ['bad', 'You lost ground after the opening.'];
}

function renderPlay() {
  const c = T.course, body = $('#opBody'), mine = played(), lastMine = mine[mine.length - 1], over = T.state === 'over';
  const back = T.view != null && T.view > 0 ? T.hist[T.view - 1] : null, show = back || lastMine;
  const plan = c.plan.length ? c.plan : c.goals;
  let main = '';
  if (show && show.cls) {
    const bad = ['inaccuracy', 'mistake', 'blunder', 'miss'].includes(show.cls);
    main += `<div class="pz-why ${bad ? 'wrong-why' : ''}"><div class="lv-cls">${badgeSvg(show.cls, 18)}<b style="color:${CLASSES[show.cls].color}">${esc(show.san)}: ${CLASSES[show.cls].label}</b></div>
      ${show.comment && (bad || back) ? `<div class="coach-text">${renderComment(show.comment.replace(/^.*?\.\s/, ''), esc)}</div>` : ''}</div>`;
  } else if (back) main += noteBox(back, back.mine);
  if (T.state === 'grade') main += '<div class="muted">Grading your move…</div>';
  if (T.state === 'wait') main += `<div class="muted">${esc(LEVELS[oppKey()].label)} is thinking…</div>`;
  if (T.state === 'review') main += '<div class="coach-text">Take it back and try something better, or play on.</div>';
  if (over) {
    if (!T.endEval) main += '<div class="muted">Judging the position…</div>';
    else {
      const [k, text] = verdict();
      main += `<div class="pz-status"><div class="${k === 'ok' ? 'result-ok' : 'result-bad'}">${text}</div></div>
        <div>${T.startEval ? `The line ended ${esc(evalWords(T.startEval, c.side))}. Now it is ${esc(evalWords(T.endEval, c.side))}.` : ''} ${T.bad ? `${T.bad} of your ${mine.length} moves lost ground.` : `None of your ${mine.length} moves lost ground.`}${T.back ? ` Take-backs: ${T.back}.` : ''}</div>`;
    }
  }
  const lv = oppKey();
  body.innerHTML = `<div class="pz-count"><span>From <b>${esc(T.line.name)}</b></span>${over ? '' : `<span class="muted small">your move ${Math.min(PLAY_MOVES, mine.length + 1)} of ${PLAY_MOVES}</span>`}
      <label class="small muted pz-level" title="Maia plays like a person with that chess.com rapid rating. Your own moves are always graded by Stockfish.">Opponent <select id="opLevel">${Object.entries(LEVELS).map(([k, v]) => `<option value="${k}" ${k === lv ? 'selected' : ''}>${v.label}</option>`).join('')}</select></label></div>
    ${!mine.length && !over ? `<div class="pz-prompt">You know the opening. Now use it: come out of the next ${PLAY_MOVES} moves with an advantage.</div>` : ''}
    <div class="op-talk" aria-live="polite">${main}</div>
    ${over ? '' : `<div class="op-about">${ul('Your plan', plan)}</div>`}
    <div class="pz-actions">
      ${T.view != null ? '<button class="btn primary" data-a="end">Back to the position</button>' : T.state === 'review' ? '<button class="btn primary" data-a="take">Take back</button><button class="btn" data-a="on">Play on</button>'
    : over ? '<button class="btn primary" data-a="again">Play again</button><button class="btn" data-a="more">Another line</button>'
    : T.state === 'yours' ? `<button class="btn" data-a="hint">Hint</button>${mine.length ? '<button class="btn" data-a="take">Take back</button>' : ''}` : ''}
      <span class="spacer"></span><button class="btn ghost" data-a="open" title="Open these moves on the Analysis board">Open in Analysis ↗</button>
    </div>${moveStrip()}`;
  $('#opLevel').addEventListener('change', (e) => { (S.settings.practice || (S.settings.practice = {})).oppLevel = e.target.value; saveSettings(); render(); });
  $$('[data-a]', body).forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.a;
    if (a === 'end') nav('end');
    else if (a === 'take') takeBack();
    else if (a === 'on') { if (played().length >= PLAY_MOVES) finish(); else reply(); }
    else if (a === 'again') startPlay(c, T.line);
    else if (a === 'more') startPlay(c);
    else if (a === 'open') openLine(T.hist.map((m) => m.uci), { orientation: c.side });
    else if (a === 'hint') {
      const k = T.token, fen = fenNow();
      evalPosition(fen, START, T.hist.map((m) => m.uci), DEPTH).then((p) => { if (T.token === k && fenNow() === fen && p.lines[0]) board.setCircles([{ sq: p.lines[0].pv[0].slice(0, 2), color: '#3fae5b' }]); }).catch(() => {});
    }
  }));
  bindStrip(body); bindLinks(body);
}
