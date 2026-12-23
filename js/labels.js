// The rules that turn the facts about a move into its label (Best, Excellent, … Blunder, Miss, Great, Brilliant).
// Pure functions of plain data: the review (analyzer.js) collects the facts, and tests/fit-labels.mjs replays the same
// functions with other numbers to find those that agree best with chess.com's own reviews.
//
// chess.com's published rules (help center, "How are moves classified?"), as we read them:
//  - Excellent … Blunder: by the winning chances (win %) the move loses.
//  - Miss: the opponent went wrong and the move doesn't make use of it.
//  - Great: a move critical to the outcome — the only good move, or one that punishes an error. Not a plain recapture.
//  - Brilliant: a good piece sacrifice — the best move or nearly so, you are not in a bad position after it, and you
//    were not completely winning even without it.
// The players' ratings play no part, so the same move gets the same label in every game.

/** every number in the rules; win % unless noted. Fitted by tests/fit-labels.mjs (`--write` replaces this block). */
export const RULES = {
  excellent: 3, // loses less than this
  good: 5,
  inaccuracy: 10,
  mistake: 23, // and a blunder from here on
  winningEase: 0.7, // still winning after the move (winningFrom or more): only this share of the loss counts
  winningFrom: 80,
  mateLost: 25, // allowing a mate is a blunder unless already below this
  missFloor: 35, // Miss after the opponent's error: still at least this well off …
  missMaterial: 2, // … or it left this much material untaken (pawns)
  missMateFloor: 30, // Miss for letting a forced mate go: still at least this well off
  greatAfterError: 8, // Great right after the opponent's error: the next best move loses this much
  greatQuiet: 20, // Great otherwise
  greatFloor: 35, // Great: at least this well off after it
  greatWinning: 90, // … and the next best move isn't winning by this much anyway
  brilliantLoss: 7, // Brilliant: gives up at most this much
  brilliantFloor: 45, // … at least this well off after it
  brilliantWinning: 94, // … and nothing else was winning by this much anyway
};

const ERRORS = new Set(['mistake', 'blunder', 'miss']);

/**
 * The label before Brilliant and Great are considered.
 * f: { legal, book, isBest, loss, bestWin, playedWin, allowsMate, hadMate, bestGain }
 * soft: share of the loss that counts (human-aware review: some of it may be engine-only); mateCounts: can the mate the
 * move allows be seen? prev: the opponent's label just before (null = unknown)
 */
export function grade(f, prev, { soft = 1, mateCounts = true } = {}, R = RULES) {
  if (f.legal === 1) return 'forced';
  if (f.book) return 'book';
  if (f.isBest) return 'best';
  const L = f.loss * soft * (f.playedWin >= R.winningFrom ? R.winningEase : 1);
  let c = L < R.excellent ? 'excellent' : L < R.good ? 'good' : L < R.inaccuracy ? 'inaccuracy' : L < R.mistake ? 'mistake' : 'blunder';
  // walking into a forced mate the best move avoided: always serious, but in a lost position a quick mate is only a
  // mistake and a distant one changes nothing
  if (f.allowsMate && mateCounts && c !== 'blunder') {
    if (f.bestWin > R.mateLost) c = 'blunder';
    else if (f.allowsMate <= 3) c = 'mistake';
  }
  if (c === 'mistake' || c === 'blunder') {
    if (ERRORS.has(prev) ? f.playedWin >= R.missFloor || f.bestGain >= R.missMaterial : f.hadMate && f.playedWin >= R.missMateFloor) c = 'miss';
  }
  return c;
}

/**
 * Great? f as above plus { secondWin, recapture, winsBack, free, queenPromo, mates, pOwn }.
 * pOwn (relative style only): share of players at the mover's rating who play it. Returns { ok, why }.
 */
export function greatCheck(f, cls, prev, R = RULES) {
  const no = (why) => ({ ok: false, why });
  if (cls !== 'best') return no('not best');
  if (f.secondWin == null) return no('no second line');
  if (f.legal <= 2) return no('hardly a choice');
  if (f.mates) return no('checkmate itself');
  if (f.recapture) return no('recapture');
  const afterError = ERRORS.has(prev);
  if (!afterError && f.winsBack) return no('wins back what was just taken');
  if (!afterError && f.free) return no('takes a free piece');
  if (f.queenPromo) return no('queen promotion');
  if (f.pOwn != null && f.pOwn >= 0.4) return no('most players at this level play it');
  if (f.secondWin >= R.greatWinning) return no('next best still completely winning');
  if (f.playedWin < R.greatFloor) return no('still losing');
  const gap = f.bestWin - f.secondWin;
  // without knowing the previous move: chess.com's published "mistake" size
  if (gap >= (prev == null ? 10 : afterError ? R.greatAfterError : R.greatQuiet)) return { ok: true, why: `only move (next best −${gap.toFixed(1)}%)` };
  if (f.pOwn != null && f.pOwn < 0.05 && gap >= 7) return { ok: true, why: 'hard to find at this level' };
  return no(`next best only −${gap.toFixed(1)}%`);
}

/** Brilliant? f as above plus { altWin, sacrifice: { ok, why } (special.js) }. Returns { ok, why }. */
export function brilliantCheck(f, cls, R = RULES) {
  const no = (why) => ({ ok: false, why });
  if (!f.sacrifice.ok) return no(f.sacrifice.why);
  if (cls !== 'best' && f.loss > R.brilliantLoss) return no('not best');
  if (f.playedWin < R.brilliantFloor) return no('worse after it');
  if (f.altWin >= R.brilliantWinning) return no('completely winning anyway');
  if (f.pOwn != null && f.pOwn >= 0.5) return no('most players at this level play it');
  return f.sacrifice;
}

/** the move's label: { cls, why } (why: for tests — what kept it from being Brilliant (b) or Great (g)) */
export function labelMove(f, prev, judged, R = RULES) {
  const cls = grade(f, prev, judged, R);
  const b = brilliantCheck(f, cls, R);
  if (b.ok) return { cls: 'brilliant', why: {} };
  const g = greatCheck(f, cls, prev, R);
  return { cls: g.ok ? 'great' : cls, why: { b: f.sacrifice.none ? undefined : b.why, g: g.ok ? undefined : g.why } };
}
