// The "Save review" bookmark (installed from tools/review-button.html). Click it on an open chess.com Game Review:
// it saves that one game's moves with chess.com's label for each as a PGN, for tests/fixtures/chesscom-reviewed/.
// It reads only what is already on the page. No names, links or account details go in the file, and nothing is sent.
(() => {
  const all = (sel, root = document) => [...root.querySelectorAll(sel)];
  const NAMES = { bestMove: 'Best', greatFind: 'GreatFind', great: 'GreatFind' };
  const nameOf = (k) => NAMES[k] || k[0].toUpperCase() + k.slice(1);

  // moves: the piece letter is an icon, the rest is text
  const sanOf = (node) => {
    let s = '';
    const walk = (n) => {
      if (n.nodeType === 3) s += n.textContent;
      else if (n.dataset && n.dataset.figurine) s += n.dataset.figurine;
      else n.childNodes.forEach(walk);
    };
    walk(node.querySelector('.node-highlight-content') || node);
    return s.replace(/\s+/g, '');
  };
  const nodes = all('.main-line-ply');
  if (!nodes.length) return alert('No moves found. Open a finished Game Review so the move list is showing, then click this again.');

  // labels: the graph under the moves has one for every move; the move list only shows icons for some of them
  const labelOf = (el) => (/analysis-(\w+)-bg/.exec(el.getAttribute('class') || '') || [])[1];
  const sets = all('.highcharts-series').map((s) => all('rect.highcharts-point', s).map(labelOf).filter(Boolean));
  const labels = sets.find((l) => l.length === nodes.length);
  if (!labels) return alert('The graph under the moves is missing or still loading, so the labels can\'t be read. Wait for the review to finish, then click this again.');

  // chess.com's evaluation after each move, from the height of the graph (it flattens out near ±4.75)
  let evals = [];
  const line = document.querySelector('.game-arc-component .highcharts-graph'), plot = document.querySelector('.game-arc-component .highcharts-plot-background');
  if (line && plot) {
    const n = (line.getAttribute('d').match(/-?\d+(\.\d+)?/g) || []).map(Number), h = +plot.getAttribute('height');
    const ys = [n[1]];
    for (let i = 7; i < n.length; i += 6) ys.push(n[i]);
    if (h && ys.length === nodes.length) evals = ys.map((y) => ((h / 2 - y) / (h / 20)).toFixed(2));
  }

  // ratings: guessed from the page if they can be found, always confirmed by you
  const seen = all('[class*="rating" i]').filter((e) => !e.children.length).map((e) => (/^\(?(\d{3,4})\)?$/.exec(e.textContent.trim()) || [])[1]).filter(Boolean);
  const flipped = !!document.querySelector('wc-chess-board.flipped, .board.flipped');
  const guess = seen.length === 2 ? (flipped ? seen : [seen[1], seen[0]]).join(', ') : '';
  const typed = prompt('Ratings in this game: White, Black  (check these are right)', guess);
  if (typed === null) return;
  const elo = typed.match(/\d{3,4}/g) || [];
  if (elo.length !== 2) return alert('Please type both ratings, like: 1200, 1185');

  const res = ((document.querySelector('.game-result') || {}).textContent || '').trim().replace(/½/g, '1/2');
  const result = /^(1-0|0-1|1\/2-1\/2)$/.test(res) ? res : '*';
  const moves = nodes.map((node, i) => {
    const san = sanOf(node), to = (san.match(/[a-h][1-8]/g) || ['-']).pop(), num = `${(i >> 1) + 1}${i % 2 ? '...' : '.'}`;
    return `${num} ${san} {[%c_effect ${to};square;${to};type;${nameOf(labels[i])}]${evals[i] ? `[%cc_eval ${evals[i]}]` : ''}}`;
  });
  const pgn = `[Event "chess.com Game Review"]\n[White "White"]\n[Black "Black"]\n[Result "${result}"]\n[WhiteElo "${elo[0]}"]\n[BlackElo "${elo[1]}"]\n\n${moves.join('\n')}\n${result}\n`;

  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([pgn], { type: 'application/x-chess-pgn' }));
  a.download = `review-${elo[0]}-${elo[1]}-${Date.now().toString(36)}.pgn`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
})();
