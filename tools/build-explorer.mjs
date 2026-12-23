// Builds data/explorer.bin.gz: an offline opening tree (move popularity + results per rating band) from a Lichess
// monthly database dump (CC0, https://database.lichess.org). The start of a dump is enough:
//
//   curl --max-time 3600 -o part.pgn.zst https://database.lichess.org/standard/lichess_db_standard_rated_YYYY-MM.pgn.zst
//   node tools/build-explorer.mjs part.pgn.zst YYYY-MM [positions]
//
// Needs Node 22.15+ (built-in zstd), nothing else. One pass: a position joins the tree once a move into it has been
// seen a few times, so rare lines never take memory. Bullet, ultrabullet and correspondence games are left out.
//
// Format (little endian, gzipped): u32 length + JSON header, then per position: 8-byte hash of its FEN (see posHash in
// js/explorer.js), u8 number of moves, and per move: u16 from|to<<6|promotion<<12, then a varint count of games, White
// win % and draw % for each rating band (the percentages only when the count isn't 0).
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { openSync, readSync, writeFileSync } from 'node:fs';
import { zstdDecompressSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Chess } from '../vendor/chess.js';
import { posHash } from '../js/explorer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_PLY = 32;
const JOIN = 6; // a move played this often (per worker) gets its position followed
const BANDS = [0, 1400, 1800, 2200]; // by average rating of the two players
const NB = BANDS.length;
const key = (fen) => fen.split(' ').slice(0, 4).join(' ');
const sum = (v) => v.reduce((a, b) => a + b, 0);

if (isMainThread) await main(); else work();

/** the dump is a chain of independent zstd frames, each announced by a 12-byte header with its size (pzstd) */
function* frames(file) {
  const fd = openSync(file, 'r');
  for (let at = 0; ;) {
    const h = Buffer.alloc(12);
    if (readSync(fd, h, 0, 12, at) < 12 || h.readUInt32LE(0) !== 0x184d2a50) return;
    const n = h.readUInt32LE(8), b = Buffer.alloc(n);
    if (readSync(fd, b, 0, n, at + 12) < n) return; // cut off here: a partial download
    yield zstdDecompressSync(b);
    at += 12 + n;
  }
}

async function main() {
  const [file, month, maxPos = 120000] = process.argv.slice(2);
  if (!file || !month) { console.error('usage: node tools/build-explorer.mjs <dump.pgn.zst> <YYYY-MM> [positions]'); process.exit(1); }
  const workers = Array.from({ length: 3 }, () => new Worker(fileURLToPath(import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 3500 } }));
  let inflight = 0, next = 0, wake = null;
  for (const w of workers) w.on('message', (m) => { if (m === 'ok') { inflight--; if (wake) { wake(); wake = null; } } });
  const send = async (buf) => {
    while (inflight >= 9) await new Promise((r) => { wake = r; });
    inflight++;
    workers[next++ % workers.length].postMessage(buf);
  };
  const t0 = Date.now();
  let rest = Buffer.alloc(0), parts = [], size = 0, total = 0;
  const flush = async () => {
    const all = Buffer.concat([rest, ...parts]);
    const cut = all.lastIndexOf('\n\n[Event ');
    if (cut < 0) { rest = all; parts = []; size = 0; return; }
    rest = Buffer.from(all.subarray(cut + 2));
    parts = []; size = 0;
    await send(all.toString('latin1', 0, cut));
  };
  for (const c of frames(file)) {
    parts.push(c); size += c.length; total += c.length;
    if (size > 8e6) await flush();
  }
  while (inflight) await new Promise((r) => { wake = r; });

  const pos = new Map(); // key -> Map(uci -> counts)
  let games = 0;
  for (const w of workers) {
    const d = await new Promise((r) => { w.once('message', r); w.postMessage('dump'); });
    w.terminate();
    games += d.games;
    for (const [k, moves] of d.pos) {
      let t = pos.get(k);
      if (!t) pos.set(k, (t = new Map()));
      for (const [u, v] of moves) { const o = t.get(u); if (o) for (let i = 0; i < v.length; i++) o[i] += v[i]; else t.set(u, v); }
    }
  }
  const ranked = [...pos].map(([k, m]) => { const rows = [...m].map(([u, v]) => [u, v, sum(v)]); return [k, rows, rows.reduce((s, r) => s + r[2], 0)]; })
    .sort((a, b) => b[2] - a[2]).slice(0, +maxPos);
  const out = [];
  let n = 0, moves = 0;
  const varint = (x) => { while (x > 127) { out.push((x & 127) | 128); x >>>= 7; } out.push(x); };
  for (const [k, rows, tot] of ranked) {
    const kept = rows.filter((r) => r[2] >= Math.max(3, tot * 0.004)).sort((a, b) => b[2] - a[2]).slice(0, 14);
    if (!kept.length) continue;
    const [hi, lo] = posHash(k);
    for (const h of [hi, lo]) out.push(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24);
    out.push(kept.length);
    for (const [u, v] of kept) {
      const sq = (s) => s.charCodeAt(0) - 97 + (s.charCodeAt(1) - 49) * 8;
      const c = sq(u) | (sq(u.slice(2)) << 6) | (' nbrq'.indexOf(u[4] || ' ') << 12);
      out.push(c & 255, c >>> 8);
      for (let b = 0; b < NB; b++) {
        const [w, d, l] = v.slice(b * 3, b * 3 + 3), g = w + d + l;
        varint(g);
        if (g) out.push(Math.round((w / g) * 100), Math.round((d / g) * 100));
      }
      moves++;
    }
    n++;
  }
  const head = Buffer.from(JSON.stringify({ source: 'Lichess rated blitz, rapid and classical games, CC0 (database.lichess.org)', month, games, bands: BANDS, positions: n }));
  const len = Buffer.alloc(4); len.writeUInt32LE(head.length);
  const gz = gzipSync(Buffer.concat([len, head, Buffer.from(out)]), { level: 9 });
  writeFileSync(path.join(HERE, '../data/explorer.bin.gz'), gz);
  console.log(`${games} games → ${n} positions, ${moves} moves, rarest seen ${ranked[ranked.length - 1][2]} times, ${(gz.length / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

function work() {
  const pos = new Map(); // key -> { fen, t: Map(san -> { n, uci, v, to }) }
  const start = new Chess().fen();
  const add = (fen) => { const k = key(fen); let p = pos.get(k); if (!p) pos.set(k, (p = { fen, t: new Map() })); return p; };
  const root = add(start);
  let games = 0;
  const field = (h, name) => { const i = h.indexOf(`[${name} "`); return i < 0 ? '' : h.slice(i + name.length + 3, h.indexOf('"', i + name.length + 3)); };
  parentPort.on('message', (msg) => {
    if (msg === 'dump') {
      parentPort.postMessage({ games, pos: [...pos].map(([k, p]) => [k, [...p.t.values()].filter((t) => t.uci).map((t) => [t.uci, [...t.v]])]).filter((x) => x[1].length) });
      return;
    }
    for (const g of msg.split('\n\n[Event ')) {
      const i = g.indexOf('\n\n');
      if (i < 0) continue;
      const h = g.slice(0, i);
      if (/bullet|correspondence/i.test(h.slice(0, 60))) continue;
      const we = +field(h, 'WhiteElo'), be = +field(h, 'BlackElo'), res = field(h, 'Result');
      const r = res === '1-0' ? 0 : res === '1/2-1/2' ? 1 : res === '0-1' ? 2 : -1;
      if (r < 0 || !we || !be) continue;
      const e = (we + be) / 2, slot = (e >= 2200 ? 3 : e >= 1800 ? 2 : e >= 1400 ? 1 : 0) * 3 + r;
      const toks = g.slice(i + 2, i + 2600).replace(/\{[^}]*\}?/g, ' ').split(/\s+/);
      games++;
      let p = root, ply = 0;
      for (const tk of toks) {
        if (ply >= MAX_PLY) break;
        const c0 = tk.charCodeAt(0);
        if (!tk || (c0 >= 48 && c0 <= 57)) { if (/^[01][-/]/.test(tk)) break; continue; } // move numbers, result
        const san = tk.replace(/[?!]+$/, '');
        let t = p.t.get(san);
        if (!t) p.t.set(san, (t = { n: 0, uci: null, v: null, to: null }));
        t.n++; ply++;
        if (!t.v) t.v = new Uint32Array(NB * 3);
        t.v[slot]++;
        if (!t.uci && t.n >= 2) {
          try { const m = new Chess(p.fen).move(san); t.uci = m.lan; t.fen = m.after; } catch { break; }
        }
        if (t.n < JOIN) break;
        if (!t.to) t.to = add(t.fen);
        p = t.to;
      }
    }
    parentPort.postMessage('ok');
  });
}
