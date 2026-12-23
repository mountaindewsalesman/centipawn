/** chess.com labels by ply, from the [%c_effect] comments (in move order) */
export function chesscomLabels(pgn) {
  const body = pgn.replace(/^\[.*\]\s*$/gm, '');
  const out = [];
  // walk the movetext: every SAN token is a ply; a following {…} comment belongs to it
  const re = /\{([^}]*)\}|(\d+\.(?:\.\.)?)|(\$\d+)|([^\s{}$]+)/g;
  let ply = -1, m;
  while ((m = re.exec(body))) {
    if (m[4] && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(m[4])) ply++;
    else if (m[1] && ply >= 0) {
      const t = /type;([A-Za-z]+)/.exec(m[1]);
      if (t && !/^(Winner|Timeout|Resign|Checkmate|Draw|Abandon|Stalemate|Skills|Tricky)/.test(t[1])) out[ply] = t[1] === 'GreatFind' ? 'great' : t[1].toLowerCase();
    }
  }
  return out;
}
