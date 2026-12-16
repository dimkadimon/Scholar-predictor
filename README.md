# Scholar Predictor

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
**Live: https://dimkadimon.github.io/Scholar-predictor/**

Predict a researcher's **future citation count and h-index** from their Google Scholar profile — then **compare two people** (or follow a **single author**) with past + future trajectories on interactive charts.

## Modes & horizons

- **Mode:** *Compare A vs B* or *Single author* (no comparison) — toggle in the controls bar.
- **Forecast horizon:** fixed at 10 years — no selector; the chart and insights always project out to +10y.
- **Forecast table milestones:** +1, +2, +5, +10 years (always all shown).

## Using it

1. **Paste a Scholar profile URL or user ID** (from `scholar.google.com/citations?user=XXXX`) into slot A (and B to compare) and hit **Fetch**.
2. If Google Scholar blocks the request, use **“Can't fetch? Paste instead”**:
   - **Profile page HTML** — open your profile in a browser, *Save Page*, then paste the source or **Load .html file** (parsed right in your browser — works on the static GitHub Pages build, no backend needed);
   - **Paper list** — one paper per line: `year, citations, title`;
   - or hit **Load demo** for a fictional researcher.
3. Charts show citations & h-index over time (solid = linear back-cast of history, dashed = projection, shaded = future), with a forecast table and insights (crossover years, milestones).
4. Knobs: **new-paper citation rate** (mean/median of past per-paper rates), **papers/year override** (blank = career average). The forecast always extends 10 years.

## Run locally (full server: direct Scholar fetch + API)

```bash
python3 server.py            # http://localhost:8765
# PORT=3000 python3 server.py
```

Requires Python 3 only — **no third-party packages** (standard library `html.parser` + `urllib`).

## GitHub Pages (static build)

The site is fully static: repo root = web root (`.nojekyll` disables Jekyll). Without the backend it still does everything except direct Scholar fetch — HTML paste/file parsing runs client-side (`parser.js`), and the Fetch button tries a few public mirrors best-effort.

## Method

For each paper *i* published in year *yᵢ* with *cᵢ* citations today:

- per-paper rate `rᵢ = cᵢ / max(ageᵢ, 0.5)` citations/year
- **future:** `citationsᵢ(t) = cᵢ + rᵢ·(t − t₀)` (linear continuation)
- **past:** linear back-cast through `(yᵢ, 0)` — history on the chart is a model reconstruction
- **new papers:** appear at career-average rate `p = N / (t₀ − first year)`; each accrues citations at the mean (or median) `r` of past papers
- **h-index at time t:** largest `h` such that ≥ `h` papers have ≥ `h` projected citations
- calibrated so the model matches current totals exactly at `t₀`

## API (local server only)

| Endpoint | Description |
|---|---|
| `GET /api/profile?user=<id-or-url>` | fetch + parse a Scholar profile (paginated to 1000 papers) |
| `POST /api/parse` `{"html": "..."}` | parse pasted profile HTML |
| `GET /api/health` | liveness (used by the UI to detect static hosting) |

## Tests

```bash
python3 test_parser.py       # server-side parser (fixture parity)
node test_model.js           # projection math
npm install && npm test      # + client-side parser (jsdom parity)
```

## Files

```
index.html      UI
style.css       styles
model.js        projection math (pure)
charts.js       dependency-free SVG line charts
parser.js       client-side Scholar HTML parser (static builds)
app.js          UI orchestration (server & static modes)
demo.js         deterministic fictional demo profiles
server.py       optional HTTP server + Scholar fetch/parse (stdlib only)
fixtures/       sample Scholar HTML for parser tests
```

## Notes & caveats

- Google Scholar has no public API; the local server scrapes public profile pages politely (100-paper pages, delays, 10-min cache). Scholar may block datacenter IPs — the paste/file fallback exists for that.
- The linear model ignores citation aging/saturation, field norms, and co-authorship effects. Treat output as a straight-line baseline, not destiny.
- Papers dated before 1950 are ignored — legacy or invalid dates would corrupt the career-start estimate.
- MIT licensed — see [LICENSE](LICENSE). Not affiliated with Google.
