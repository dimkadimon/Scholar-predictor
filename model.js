"use strict";
/* Scholar Future — linear citation projection model (pure functions). */
const Model = (() => {
  function fractionalYear(d = new Date()) {
    const y = d.getFullYear();
    const start = new Date(y, 0, 1).getTime();
    const end = new Date(y + 1, 0, 1).getTime();
    return y + (d.getTime() - start) / (end - start);
  }

  const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  function median(a) {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /** Largest h such that at least h papers have >= h citations. */
  function computeH(cites) {
    const s = [...cites].sort((a, b) => b - a);
    let h = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] >= i + 1) h = i + 1;
      else break;
    }
    return h;
  }

  /**
   * Build a projection model from a paper list.
   * papers: [{year, citations}]
   * opts: { t0, horizon, pubRateOverride, rateNewMode: 'mean'|'median', step }
   *
   * Assumptions
   *  - each paper i accrues citations linearly at rate r_i = c_i / max(age_i, 0.5)
   *  - future: c_i(t) = c_i + r_i*(t - t0); past: back-cast through (year_i, 0)
   *  - new papers appear at the career average rate p = N / (t0 - firstYear)
   *  - each new paper accrues citations at the mean/median r of past papers
   *  - h(t) recomputed from all projected paper counts at each t
   * At t = t0 the model reproduces the current totals exactly.
   */
  function buildModel(papers, opts = {}) {
    const t0 = opts.t0 ?? fractionalYear();
    const horizon = opts.horizon ?? 20;
    const step = opts.step ?? 0.25;
    const rateNewMode = opts.rateNewMode === "median" ? "median" : "mean";

    const clean = (Array.isArray(papers) ? papers : [])
      .filter((p) => p && typeof p === "object")
      .map((p) => ({
        year: Number(p.year),
        citations: Math.max(0, Number(p.citations) || 0),
      }))
      // Drop missing/garbage years, anything before 1950, and >1 year in the future.
      .filter((p) => Number.isFinite(p.year) && p.year >= 1950 && p.year <= t0 + 1)
      .sort((a, b) => a.year - b.year);

    if (!clean.length) return null;

    const firstYear = clean[0].year;
    const lastYear = clean[clean.length - 1].year;
    const nPapers = clean.length;
    const totalCitationsNow = clean.reduce((s, p) => s + p.citations, 0);

    // Per-paper slopes, anchored so that count(t0) == current citations.
    const items = clean.map((p) => {
      const age = Math.max(t0 - p.year, 0.5);
      const rate = p.citations / age;
      return { year: p.year, citations: p.citations, age, rate };
    });
    const slopes = items.map((i) => i.rate);

    const rateNew = rateNewMode === "median" ? median(slopes) : mean(slopes);
    const careerSpan = Math.max(t0 - firstYear, 1);
    const pubRate =
      opts.pubRateOverride != null && Number.isFinite(Number(opts.pubRateOverride))
        ? Math.max(0, Number(opts.pubRateOverride))
        : nPapers / careerSpan;

    // Discrete future papers, evenly spaced from t0.
    const maxFuture = 3000;
    const nFuture = Math.min(Math.round(pubRate * horizon), maxFuture);
    const future = [];
    for (let j = 1; j <= nFuture; j++) future.push(t0 + (j - 0.5) / Math.max(pubRate, 1e-9));

    function citationsAt(t) {
      let s = 0;
      for (const it of items) {
        if (t >= it.year) s += Math.max(0, it.citations + it.rate * (t - t0));
      }
      for (const pt of future) {
        if (t > pt) s += rateNew * (t - pt);
      }
      return s;
    }

    function hAt(t) {
      const cs = [];
      for (const it of items) {
        if (t >= it.year) cs.push(Math.max(0, it.citations + it.rate * (t - t0)));
      }
      for (const pt of future) {
        if (t > pt) cs.push(rateNew * (t - pt));
      }
      return computeH(cs);
    }

    function at(t) {
      return { t, citations: citationsAt(t), h: hAt(t) };
    }

    // Time series (past + future), including an exact point at t0.
    const start = firstYear - 1;
    const end = t0 + horizon;
    const series = [];
    const push = (t) => {
      if (series.length && Math.abs(series[series.length - 1].t - t) < 1e-9) return;
      series.push(at(t));
    };
    for (let t = start; t < t0 - 1e-9; t += step) push(t);
    push(t0);
    for (let t = t0 + step; t < end - 1e-9; t += step) push(t);
    push(end);

    return {
      t0,
      horizon,
      firstYear,
      lastYear,
      nPapers,
      totalCitationsNow,
      hNow: hAt(t0),
      i10Now: clean.filter((p) => p.citations >= 10).length,
      pubRate,
      rateNew,
      rateNewMode,
      nFuture,
      citationsAt,
      hAt,
      at,
      series,
    };
  }

  function fmtCompact(v) {
    if (!Number.isFinite(v)) return "–";
    const a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, "") + "M";
    if (a >= 1e3) return (v / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, "") + "k";
    return String(Math.round(v));
  }

  const fmtInt = (v) => Math.round(v).toLocaleString("en-US");

  return { fractionalYear, buildModel, computeH, fmtCompact, fmtInt, mean, median };
})();
