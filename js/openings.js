// Opening names + book detection from the lichess chess-openings database (CC0).
let db = null;
let loading = null;

export const epd = (fen) => fen.split(' ').slice(0, 4).join(' ');

export function loadOpenings() {
  if (db) return Promise.resolve(db);
  if (!loading) {
    // relative to this file, so it also works inside the background worker
    loading = fetch(new URL('../data/openings.json', import.meta.url))
      .then((r) => r.json())
      .then((j) => { db = { named: j.named, book: new Set(j.book) }; return db; })
      .catch(() => { db = { named: {}, book: new Set() }; return db; });
  }
  return loading;
}

export const isBook = (fen) => !!db && db.book.has(epd(fen));
export const openingAt = (fen) => (db && db.named[epd(fen)]) || null;

/** deepest named opening reached along a list of FENs → { eco, name, ply } */
export function identifyOpening(fens) {
  let found = null;
  for (let i = 0; i < fens.length && i < 40; i++) {
    const o = openingAt(fens[i]);
    if (o) found = { eco: o[0], name: o[1], ply: i };
  }
  return found;
}

/** every named opening a list of positions passes through, first to last → [{ eco, name, ply }] */
export function openingsAlong(fens) {
  const out = [];
  for (let i = 0; i < fens.length && i < 40; i++) {
    const o = openingAt(fens[i]);
    if (o && (!out.length || out[out.length - 1].name !== o[1])) out.push({ eco: o[0], name: o[1], ply: i });
  }
  return out;
}

// ---------------------------------------------------------------- every named line, and searching by name or moves

let lines = null; // [{ eco, name, san: [...] , text }]
let linesLoading = null;
export function loadLines() {
  if (!linesLoading) {
    linesLoading = fetch(new URL('../data/opening-lines.json', import.meta.url))
      .then((r) => r.json())
      .then((j) => {
        // one entry per name: its shortest move order
        const by = new Map();
        for (const [eco, name, pgn] of j) {
          const san = pgn.split(' '), had = by.get(name);
          if (!had || san.length < had.san.length) by.set(name, { eco, name, san, text: `${norm(name)} ${eco.toLowerCase()}` });
        }
        return (lines = [...by.values()]);
      })
      .catch(() => { linesLoading = null; return []; });
  }
  return linesLoading;
}
export const lineByName = (name) => (lines || []).find((l) => l.name === name) || null;

/** "King's Indian: Sämisch" → "kings indian samisch": case, accents and punctuation don't matter in a search */
export const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** a search typed as moves ("1.e4 c6 2.d4", "d4 d5 c4") → ['e4', 'c6', 'd4'], otherwise null */
export function asMoves(q) {
  const toks = String(q || '').replace(/\d+\.+/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!toks.length || !toks.every((t) => /^([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?|O-O(-O)?)[+#]?$/.test(t))) return null;
  return toks.map((t) => t.replace(/[+#]$/, ''));
}
export const startsWithMoves = (sans, want) => want.every((m, i) => sans[i] && sans[i].replace(/[+#]$/, '') === m);

/** does every word of the (normalized) search appear in the text, in any order? */
export const hasWords = (text, words) => words.every((w) => text.includes(w));

/** named openings matching a search by name, ECO code or moves; the most general ones first */
export function searchOpenings(q, max = 40) {
  if (!lines) return [];
  const mv = asMoves(q);
  const words = norm(q).split(' ').filter(Boolean);
  if (!mv && !words.length) return [];
  const hit = mv ? lines.filter((l) => startsWithMoves(l.san, mv)) : lines.filter((l) => hasWords(l.text, words));
  const first = mv ? '' : words[0];
  return hit.sort((a, b) => (b.text.startsWith(first) - a.text.startsWith(first)) || a.name.split(/[:,]/).length - b.name.split(/[:,]/).length || a.san.length - b.san.length || a.name.localeCompare(b.name)).slice(0, max);
}
