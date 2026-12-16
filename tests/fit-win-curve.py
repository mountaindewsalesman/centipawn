# Rating-aware win curve (js/evals.js K_BY_ELO): how well players at each rating convert an engine advantage.
# Streams the start of a lichess database month (CC0, database.lichess.org), keeps games with engine evals between
# players within 150 points, samples every 6th eval from ply 12 on, and fits score = 1/(1+exp(-k*cp)) per
# 200-point rating band (maximum likelihood).
#
#   pip install zstandard
#   curl -s -r 0-700000000 https://database.lichess.org/standard/lichess_db_standard_rated_2020-06.pgn.zst \
#     | python3 tests/fit-win-curve.py 120000
import sys, re, io, math, collections
import zstandard

maxgames = int(sys.argv[1]) if len(sys.argv) > 1 else 120000
txt = io.TextIOWrapper(zstandard.ZstdDecompressor().stream_reader(sys.stdin.buffer, read_across_frames=True), encoding='utf-8', errors='ignore')
EV = re.compile(r'\[%eval ([-#\d.]+)\]')
hdr, n, samples = {}, 0, []
try:
    for line in txt:
        if line.startswith('['):
            k, _, v = line[1:].partition(' ')
            hdr[k] = v.strip().rstrip(']').strip('"')
            continue
        if not line.strip():
            continue
        if '%eval' in line and hdr.get('Result') in ('1-0', '0-1', '1/2-1/2'):
            try:
                we, be = int(hdr['WhiteElo']), int(hdr['BlackElo'])
                base = int(hdr.get('TimeControl', '0+0').split('+')[0])
            except ValueError:
                hdr = {}
                continue
            if abs(we - be) <= 150 and base >= 180 and hdr.get('Termination') in ('Normal', 'Time forfeit'):
                s = {'1-0': 1, '0-1': 0}.get(hdr['Result'], .5)
                evs = EV.findall(line)
                for k in range(12, len(evs), 6):
                    if evs[k].startswith('#'):
                        continue
                    cp = float(evs[k]) * 100
                    if abs(cp) <= 1500:
                        samples.append(((we + be) // 2, cp, s))
                n += 1
                if n >= maxgames:
                    break
        hdr = {}
except zstandard.ZstdError:
    pass  # a cut-off download ends mid-frame

def fit(xs):
    def nll(k):
        t = 0
        for cp, s in xs:
            p = min(max(1 / (1 + math.exp(-k * cp)), 1e-6), 1 - 1e-6)
            t -= s * math.log(p) + (1 - s) * math.log(1 - p)
        return t
    lo, hi = 0.0002, 0.01
    for _ in range(40):
        a, b = lo + (hi - lo) * 0.382, lo + (hi - lo) * 0.618
        if nll(a) < nll(b):
            hi = b
        else:
            lo = a
    return (lo + hi) / 2

bands = collections.defaultdict(list)
for r, cp, s in samples:
    bands[(r // 200) * 200].append((cp, s))
print(f'{n} games, {len(samples)} samples')
for b in sorted(bands):
    if len(bands[b]) >= 3000:
        print(f'[{b + 100}, {fit(bands[b]):.5f}],  # {len(bands[b])} samples')
