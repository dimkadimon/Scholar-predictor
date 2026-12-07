"use strict";
/* Deterministic fictional demo profiles so the app works with no network. */
const Demo = (() => {
  function lcg(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  const NOW = 2026.92; // matches Dec 2026 for demo consistency

  function stats(papers) {
    const total = papers.reduce((s, p) => s + p.citations, 0);
    return {
      citations: { all: total, since: null },
      h_index: { all: Model.computeH(papers.map((p) => p.citations)), since: null },
      i10_index: { all: papers.filter((p) => p.citations >= 10).length, since: null },
    };
  }

  /** Rising star: PhD ~2015, accelerating output and impact. */
  function personA() {
    const rnd = lcg(20260101);
    const papers = [];
    for (let y = 2015; y <= 2026; y++) {
      const base = y < 2019 ? 3 : y < 2022 ? 5 : 7;
      const n = Math.max(1, Math.round(base + (rnd() * 4 - 1.5)));
      for (let k = 0; k < n; k++) {
        const hot = rnd() < 0.12;
        const rate = (6 + rnd() * rnd() * 70) * (y >= 2021 ? 1.4 : 1) * (hot ? 4 : 1);
        const age = Math.max(NOW - y, 0.5);
        papers.push({ year: y, citations: Math.round(rate * age * (0.4 + rnd() * 0.9)) });
      }
    }
    return {
      name: "Dr. Maya Chen",
      affiliation: "Northbridge University · AI systems",
      interests: ["machine learning", "HCI", "AI safety"],
      papers,
      metrics: stats(papers),
      source: "demo",
    };
  }

  /** Established veteran: career since 1997, huge stock, steadier growth. */
  function personB() {
    const rnd = lcg(987654321);
    const papers = [];
    for (let y = 1997; y <= 2026; y++) {
      const n = Math.max(2, Math.round(4 + (rnd() * 4 - 1.5)));
      for (let k = 0; k < n; k++) {
        const hot = rnd() < 0.06;
        const rate = (4 + rnd() * rnd() * 30) * (y >= 2018 ? 1.3 : 1) * (hot ? 5 : 1);
        const age = Math.max(NOW - y, 0.5);
        papers.push({ year: y, citations: Math.round(rate * age * (0.4 + rnd() * 0.9)) });
      }
    }
    return {
      name: "Prof. Haruto Sato",
      affiliation: "Meridian Institute · condensed matter",
      interests: ["physics", "materials", "quantum devices"],
      papers,
      metrics: stats(papers),
      source: "demo",
    };
  }

  return { personA, personB };
})();
