// Runs Maia-3 off the main thread. Messages in: { id, fen, history?, eloSelf, eloOppo, style }, out:
// { id, move, policy (top moves), value } or { id, error }. With kind: 'policy' it only reports the full move
// distribution: { id, policy: [[uci, prob]…], value }.
import { Chess } from '../vendor/chess.js';
import { loadMaia, legalLogits, softmax } from '../vendor/maia3/maia3.js';

let model = null;
const WEIGHTS = new URL('../vendor/maia3/maia3-5m.safetensors', import.meta.url).href;
const CACHE = 'maia3-5m-v1'; // rename when the weights change

/** the model file (20 MB): from the browser's cache, else downloaded, reporting every chunk so a slow line isn't taken for a dead one */
async function weights() {
  const cache = await self.caches?.open(CACHE).catch(() => null);
  const hit = await cache?.match(WEIGHTS).catch(() => null);
  if (hit) return hit.arrayBuffer();
  const r = await fetch(WEIGHTS);
  if (!r.ok) throw new Error(`Maia weights not found (${r.status})`);
  const parts = [];
  for (const reader = r.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    self.postMessage({ loading: true });
  }
  const blob = new Blob(parts);
  await cache?.put(WEIGHTS, new Response(blob)).catch(() => {});
  return blob.arrayBuffer();
}

const ready = weights().then((buf) => { model = loadMaia(buf); self.postMessage({ ready: true }); });
ready.catch((e) => self.postMessage({ failed: String((e && e.message) || e) }));

// Playstyles: how the move is drawn from Maia's human move probabilities.
//  temperature < 1 sticks to the most typical moves, > 1 makes it more erratic; `bias` reweights certain moves.
const STYLES = {
  natural: { temperature: 1 },
  steady: { temperature: 0.55 },
  wild: { temperature: 1.45 },
  aggressive: { temperature: 1, bias: aggressive },
  solid: { temperature: 0.8, bias: solid },
};

const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const dist = (a, b) => Math.max(Math.abs(a.charCodeAt(0) - b.charCodeAt(0)), Math.abs(+a[1] - +b[1]));

/** checks, captures and moves toward the enemy king are more tempting */
function aggressive(m, kingSq) {
  let f = 1;
  if (m.san.includes('+')) f *= 2.4;
  if (m.captured) f *= 1.5;
  if (kingSq && m.piece !== 'k' && dist(m.to, kingSq) < dist(m.from, kingSq)) f *= 1.35;
  if (m.piece === 'p' && kingSq && Math.abs(m.to.charCodeAt(0) - kingSq.charCodeAt(0)) <= 1) f *= 1.3; // pawn storm
  if (m.flags.includes('k') || m.flags.includes('q')) f *= 0.7; // castling is for later
  return f;
}

/** castling, even trades and keeping it simple; fewer adventures */
function solid(m) {
  let f = 1;
  if (m.flags.includes('k') || m.flags.includes('q')) f *= 2.2;
  if (m.captured && VAL[m.captured] >= VAL[m.piece]) f *= 1.4; // trading down / winning material
  if (m.san.includes('+')) f *= 0.7;
  if (m.piece === 'k' && !m.flags.includes('k') && !m.flags.includes('q')) f *= 0.8;
  return f;
}

self.onmessage = async (e) => {
  const { id, kind, fen, history, eloSelf, eloOppo, style = 'natural' } = e.data;
  try {
    await ready;
    let input = { fen, history, eloSelf, eloOppo };
    let res;
    try { res = legalLogits(model, input); } catch {
      // a history that doesn't lead to this position: use the position alone
      input = { fen, eloSelf, eloOppo };
      res = legalLogits(model, input);
    }
    const { moves, logits, value } = res;
    if (!moves.length) throw new Error('no legal moves');
    const probs = softmax(logits);
    if (kind === 'policy') {
      // the whole distribution, for game reviews ("how many players at this level find this move?")
      const [loss, draw, win] = softmax(Float64Array.from(value));
      self.postMessage({ id, policy: moves.map((m, i) => [m, probs[i]]).sort((a, b) => b[1] - a[1]), value: { win, draw, loss } });
      return;
    }
    const st = STYLES[style] || STYLES.natural;
    let p = softmax(logits, st.temperature);
    if (st.bias) {
      const c = new Chess(fen);
      const verbose = c.moves({ verbose: true });
      const enemy = fen.split(' ')[1] === 'w' ? 'b' : 'w';
      let kingSq = null;
      for (const row of c.board()) for (const x of row) if (x && x.type === 'k' && x.color === enemy) kingSq = x.square;
      const byUci = new Map(verbose.map((m) => [m.from + m.to + (m.promotion || ''), m]));
      let sum = 0;
      p = p.map((v, i) => { const m = byUci.get(moves[i]); const w = v * (m ? st.bias(m, kingSq) : 1); sum += w; return w; });
      p = p.map((v) => v / sum);
    }
    // sample
    let r = Math.random(), pick = moves.length - 1;
    for (let i = 0; i < p.length; i++) { r -= p[i]; if (r < 0) { pick = i; break; } }
    const top = moves.map((m, i) => [m, probs[i]]).sort((a, b) => b[1] - a[1]).slice(0, 8);
    const [loss, draw, win] = softmax(Float64Array.from(value));
    self.postMessage({ id, move: moves[pick], policy: top, value: { win, draw, loss } });
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
