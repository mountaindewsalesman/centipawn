// Node stand-in for the Maia worker: loads the same vendored Maia-3 weights in-process and answers the app's
// policy requests (js/maia.js setMaiaBackend). Used by the test scripts so they can run the human-aware review.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMaia, legalLogits, softmax } from '../vendor/maia3/maia3.js';
import { setMaiaBackend } from '../js/maia.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function useNodeMaia() {
  const buf = readFileSync(join(ROOT, 'vendor/maia3/maia3-5m.safetensors'));
  const model = loadMaia(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  setMaiaBackend(({ kind, fen, history, eloSelf, eloOppo }) => {
    if (kind !== 'policy') throw new Error('node Maia: policy requests only');
    let res;
    try { res = legalLogits(model, { fen, history, eloSelf, eloOppo }); } catch { res = legalLogits(model, { fen, eloSelf, eloOppo }); }
    const { moves, logits, value } = res;
    if (!moves.length) throw new Error('no legal moves');
    const probs = softmax(logits);
    const [loss, draw, win] = softmax(Float64Array.from(value));
    return { policy: moves.map((m, i) => [m, probs[i]]).sort((a, b) => b[1] - a[1]), value: { win, draw, loss } };
  });
}
