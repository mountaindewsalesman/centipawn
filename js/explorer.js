// Opening explorer (offline tree of Lichess games, data/explorer.bin.gz) and the endgame tablebase,
// rendered as one "Explorer" box under the analysis board's move list.
import { Chess } from '../vendor/chess.js';
import { S, $$, esc, saveSettings } from './state.js';
import { probe, inTablebase, describe } from './tablebase.js';

let tree = null; // { bands, games, month, at: Map(hash -> offset), buf }
let loading = null;

/** two 32-bit hashes of a position (FEN without the clocks); the file stores these instead of the FENs */
export function posHash(k) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < k.length; i++) {
    const c = k.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return [a >>> 0, b >>> 0];
}
const hashKey = (hi, lo) => (hi & 0x1fffff) * 4294967296 + lo; // 53 bits, so it is exact as a number

/** index the unpacked file (format: tools/build-explorer.mjs) */
function readTree(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = dv.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + n)));
  const at = new Map();
  let p = 4 + n;
  while (p < buf.length) {
    at.set(hashKey(dv.getUint32(p, true), dv.getUint32(p + 4, true)), p + 8);
    p += 8;
    for (let k = buf[p++]; k > 0; k--) {
      p += 2;
      for (let b = 0; b < head.bands.length; b++) { const some = buf[p] !== 0; while (buf[p] > 127) p++; p += some ? 3 : 1; }
    }
  }
  return { ...head, at, buf };
}

export function loadExplorer() {
  if (tree) return Promise.resolve(tree);
  if (!loading) {
    loading = fetch(new URL('../data/explorer.bin.gz', import.meta.url))
      .then(async (r) => {
        if (!r.ok) return null;
        const raw = new Uint8Array(await r.arrayBuffer());
        // some servers unpack .gz files on the way: only unpack what is still packed
        const buf = raw[0] === 0x1f && raw[1] === 0x8b
          ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : raw;
        return (tree = readTree(buf));
      })
      .catch(() => null);
  }
  return loading;
}
/** for scripts: use an unpacked file */
export function useExplorerData(buf) { tree = readTree(buf); }

export const BAND_LABELS = ['Under 1400', '1400–1800', '1800–2200', '2200+'];

const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
const SQ = (i) => 'abcdefgh'[i & 7] + ((i >> 3) + 1);

/** [{ uci, bands: [[games, White wins, draws], …] }] of a position, or null */
function rawMoves(fen) {
  if (!tree) return null;
  let p = tree.at.get(hashKey(...posHash(key(fen))));
  if (p === undefined) return null;
  const buf = tree.buf, out = [];
  for (let k = buf[p++]; k > 0; k--) {
    const c = buf[p] | (buf[p + 1] << 8); p += 2;
    const row = { uci: SQ(c & 63) + SQ((c >> 6) & 63) + ' nbrq'[c >> 12].trim(), bands: [] };
    for (let b = 0; b < tree.bands.length; b++) {
      let n = 0, sh = 0, x;
      do { x = buf[p++]; n += (x & 127) * 2 ** sh; sh += 7; } while (x > 127);
      const w = n ? (buf[p++] * n) / 100 : 0, d = n ? (buf[p++] * n) / 100 : 0;
      row.bands.push([n, w, d]);
    }
    out.push(row);
  }
  return out;
}

/** rows of { san, n, w, d, l }, sorted, with each move's share */
function withShares(rows, turn) {
  const total = rows.reduce((s, r) => s + r.n, 0);
  if (!total) return null;
  rows = rows.sort((a, b) => b.n - a.n).map((r) => ({ ...r, pct: (r.n / total) * 100 }));
  rows.total = total;
  rows.turn = turn;
  return rows;
}

/**
 * Moves played from this position in the tree, most popular first, or null if the position isn't in it.
 * band: 'all' or 0..3. Each row: { uci, san, n, w, d, l, pct } — w/l are White/Black wins.
 */
export function explorerMoves(fen, band = 'all') {
  const raw = rawMoves(fen);
  if (!raw) return null;
  const bands = /^[0-3]$/.test(String(band)) ? [+band] : [0, 1, 2, 3];
  const legal = new Map(new Chess(fen).moves({ verbose: true }).map((m) => [m.lan, m.san]));
  return withShares(raw.map(({ uci, bands: v }) => {
    let n = 0, w = 0, d = 0;
    for (const b of bands) { n += v[b][0]; w += v[b][1]; d += v[b][2]; }
    return { uci, san: legal.get(uci), n, w, d, l: Math.max(0, n - w - d) };
  }).filter((r) => r.san && r.n > 0), fen.split(' ')[1]);
}

/** the same from Lichess's masters database (over-the-board games of 2200+ players); online only, null if unreachable */
const mastersCache = new Map();
export function mastersMoves(fen) {
  const k = key(fen);
  if (!mastersCache.has(k)) {
    mastersCache.set(k, fetch(`https://explorer.lichess.ovh/masters?topGames=0&moves=12&fen=${encodeURIComponent(fen)}`, { signal: AbortSignal.timeout(6000) })
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((j) => {
        const legal = new Map(new Chess(fen).moves({ verbose: true }).map((m) => [m.san, m.lan])); // (its castling is written king-takes-rook)
        return { rows: withShares(j.moves.filter((m) => legal.has(m.san)).map((m) => ({ uci: legal.get(m.san), san: m.san, n: m.white + m.draws + m.black, w: m.white, d: m.draws, l: m.black })), fen.split(' ')[1]) };
      })
      .catch(() => { mastersCache.delete(k); return null; }));
  }
  return mastersCache.get(k);
}

/** the side to move's score with a move (0–100) */
export const scoreFor = (r, turn) => ((turn === 'w' ? r.w : r.l) + r.d / 2) / r.n * 100;

/** pick a reply weighted by popularity (for drills); null if unknown */
export function popularReply(fen, band = 'all', { minPct = 5 } = {}) {
  const rows = explorerMoves(fen, band);
  if (!rows) return null;
  const pool = rows.filter((r) => r.pct >= minPct);
  if (!pool.length) return null;
  let x = Math.random() * pool.reduce((s, r) => s + r.n, 0);
  for (const r of pool) { if ((x -= r.n) <= 0) return r; }
  return pool[0];
}

const fmtN = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));

const monthName = (m) => (m ? new Date(m + '-15').toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : '');

let token = 0;

/**
 * Fill `box` for this position. onPlay(uci) plays a move; `played` (uci) is marked as the game move.
 * Hides the box when there's nothing to show.
 */
export async function renderExplorerBox(box, fen, { onPlay, played } = {}) {
  const my = ++token;
  if (inTablebase(fen)) {
    box.classList.remove('hidden');
    box.innerHTML = '<div class="ex-head"><span>Endgame tablebase</span><span class="muted">looking up…</span></div>';
    const res = await probe(fen);
    if (my !== token) return;
    if (!res) { box.innerHTML = '<div class="ex-head"><span>Endgame tablebase</span><span class="muted">unavailable offline</span></div>'; return; }
    const turn = fen.split(' ')[1];
    const side = turn === 'w' ? 'White' : 'Black', other = turn === 'w' ? 'Black' : 'White';
    const verdict = res.outcome === 'draw' ? 'Draw with perfect play'
      : res.outcome === 'win' ? `${side} wins${res.dtm ? ` — ${describe('win', res.dtm)}` : ''}`
      : `${other} wins${res.dtm ? ` — ${describe('win', res.dtm)}` : ''}`;
    const label = { win: 'Win', draw: 'Draw', loss: 'Loss' };
    const rows = res.moves.slice(0, 12).map((m) => `<div class="ex-row tb ${m.uci === played ? 'played' : ''}" data-uci="${esc(m.uci)}" title="${m.uci === played ? 'Played in the game' : ''}">
        <span class="san">${esc(m.san)}</span><span class="tb-res tb-${m.outcome}">${label[m.outcome] || '?'}</span>
        <span class="muted">${m.dtm != null && m.outcome !== 'draw' ? `${m.outcome === 'win' ? 'mate' : 'mated'} in ${Math.ceil(m.dtm / 2)}` : m.dtz != null && m.outcome !== 'draw' ? `DTZ ${Math.abs(m.dtz)}` : ''}</span></div>`).join('');
    box.innerHTML = `<div class="ex-head"><span>Endgame tablebase · <b class="tb-v tb-${res.outcome}">${esc(verdict)}</b></span><span class="muted" title="Exact results for positions with 7 or fewer pieces, from the free Lichess tablebase">≤7 pieces · exact</span></div>${rows || '<div class="muted ex-empty">No legal moves.</div>'}`;
    bind(box, onPlay);
    return;
  }
  await loadExplorer();
  if (my !== token) return;
  const band = S.settings.explorerBand ?? 'all', masters = band === 'masters';
  const online = masters ? await mastersMoves(fen) : null;
  if (my !== token) return;
  const rows = masters ? online && online.rows : explorerMoves(fen, band);
  const opt = (v, l) => `<option value="${v}" ${String(band) === String(v) ? 'selected' : ''}>${l}</option>`;
  const from = masters ? 'Over-the-board games of players rated 2200 and up' : tree ? `${tree.source}, ${monthName(tree.month)}` : '';
  const head = `<div class="ex-head"><span>Opening explorer${rows ? ` · <span class="muted" title="${esc(from)}">${fmtN(rows.total)} ${masters ? 'master' : 'Lichess'} games</span>` : ''}</span>
      <select class="ex-band" title="Average Lichess rating of the two players (Lichess ratings usually run a few hundred points higher than chess.com ratings)">${opt('all', 'All ratings')}${BAND_LABELS.map((l, i) => opt(i, l)).join('')}${opt('masters', 'Masters (online)')}</select></div>`;
  const bindBand = () => $$('.ex-band', box).forEach((el) => el.addEventListener('change', () => {
    S.settings.explorerBand = /^[0-3]$/.test(el.value) ? +el.value : el.value;
    saveSettings();
    renderExplorerBox(box, fen, { onPlay, played });
  }));
  if (!rows) {
    const why = masters ? (online ? 'No master games from this position.' : "The masters database can't be reached right now.")
      : `No games here. The explorer follows common lines up to move 16${tree ? '' : ' (its data file is missing)'}; the endgame tablebase takes over with 7 or fewer pieces.`;
    box.innerHTML = `${head}<div class="ex-empty muted">${why}</div>`;
    bindBand();
    return;
  }
  const turn = rows.turn;
  const body = rows.slice(0, 8).map((r) => {
    const W = (r.w / r.n) * 100, D = (r.d / r.n) * 100, L = 100 - W - D;
    const sc = scoreFor(r, turn);
    return `<div class="ex-row ${r.uci === played ? 'played' : ''}" data-uci="${esc(r.uci)}" title="${fmtN(r.n)} games · ${turn === 'w' ? 'White' : 'Black'} scored ${sc.toFixed(0)}%${r.uci === played ? ' · played in the game' : ''}">
      <span class="san">${esc(r.san)}</span><span class="pct">${r.pct < 1 ? '<1' : r.pct.toFixed(0)}%</span><span class="n muted">${fmtN(r.n)}</span>
      <span class="wdl"><i class="w" style="width:${W}%">${W >= 14 ? W.toFixed(0) + '%' : ''}</i><i class="d" style="width:${D}%">${D >= 14 ? D.toFixed(0) + '%' : ''}</i><i class="l" style="width:${L}%">${L >= 14 ? L.toFixed(0) + '%' : ''}</i></span></div>`;
  }).join('');
  box.innerHTML = `${head}
    <div class="ex-cols muted"><span>Move</span><span>Played</span><span></span><span>White · Draw · Black</span></div>${body}`;
  bindBand();
  bind(box, onPlay);
}

function bind(box, onPlay) {
  $$('.ex-row', box).forEach((el) => el.addEventListener('click', () => onPlay && onPlay(el.dataset.uci)));
}
