// Model sanity tests: node test_model.js
"use strict";
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "model.js"), "utf8");
const sandbox = {};
new Function("window", src + "\n;window.Model = Model;")(sandbox);
const Model = sandbox.Model;

let failed = 0;
function check(label, cond, extra = "") {
  if (cond) console.log(`  ok  ${label}`);
  else { failed++; console.log(`FAIL  ${label} ${extra}`); }
}

const papers = [
  { year: 2015, citations: 500 },
  { year: 2018, citations: 300 },
  { year: 2020, citations: 120 },
  { year: 2023, citations: 40 },
  { year: 2025, citations: 5 },
];
const t0 = 2026.9;
const m = Model.buildModel(papers, { t0, horizon: 20 });

check("builds model", !!m);
check("pubRate ≈ N/span", Math.abs(m.pubRate - 5 / (t0 - 2015)) < 1e-9, `got ${m.pubRate}`);
check("nFuture = round(pubRate*20)", m.nFuture === Math.round((5 / (t0 - 2015)) * 20), `got ${m.nFuture}`);

const sum = papers.reduce((s, p) => s + p.citations, 0);
check("calibrated at t0", Math.abs(m.citationsAt(t0) - sum) < 1e-6, `got ${m.citationsAt(t0)} want ${sum}`);
check("h at t0 = 5", m.hAt(t0) === 5, `got ${m.hAt(t0)}`);

let mono = true;
for (let i = 1; i < m.series.length; i++)
  if (m.series[i].citations + 1e-9 < m.series[i - 1].citations) mono = false;
check("citations non-decreasing over series", mono);

let hmono = true;
for (let i = 1; i < m.series.length; i++)
  if (m.series[i].h < m.series[i - 1].h) hmono = false;
check("h-index non-decreasing over series", hmono);

check("future > present", m.citationsAt(t0 + 20) > sum);
check("series includes exact t0 point", m.series.some((p) => Math.abs(p.t - t0) < 1e-9));
check("series spans to t0+horizon", Math.abs(m.series[m.series.length - 1].t - (t0 + 20)) < 1e-9);

check("empty input -> null", Model.buildModel([], {}) === null);
check("garbage input -> null", Model.buildModel([{ year: "x" }, null], {}) === null);

const mOld = Model.buildModel([{ year: 1949, citations: 5000 }, { year: 1899, citations: 999 }, ...papers], { t0, horizon: 20 });
check("pre-1950 papers excluded", mOld.firstYear === 2015, `got ${mOld.firstYear}`);
check("calibration ignores pre-1950 papers", Math.abs(mOld.citationsAt(t0) - sum) < 1e-6, `got ${mOld.citationsAt(t0)}`);
check("only pre-1950 papers -> null", Model.buildModel([{ year: 1900, citations: 5 }], { t0 }) === null);

const m2 = Model.buildModel([{ year: 2026, citations: 10 }], { t0: 2026.9 });
check("age floor works (rate = 10/0.9)", Math.abs(m2.rateNew - 10 / 0.9) < 1e-9, `got ${m2.rateNew}`);
check("recent paper calibrated", Math.abs(m2.citationsAt(2026.9) - 10) < 1e-6);

const m3 = Model.buildModel(papers, { t0, horizon: 10, pubRateOverride: 0 });
check("pub override 0 -> no future papers", m3.pubRate === 0 && m3.nFuture === 0);

const m4 = Model.buildModel(papers, { t0, rateNewMode: "median" });
const sorted = papers.map((p) => p.citations / Math.max(t0 - p.year, 0.5)).sort((a, b) => a - b);
check("median rate mode", Math.abs(m4.rateNew - sorted[2]) < 1e-9, `got ${m4.rateNew} want ${sorted[2]}`);

check("computeH basic", Model.computeH([10, 9, 8, 1]) === 3);
check("computeH all zero", Model.computeH([0, 0, 0]) === 0);
check("computeH classic", Model.computeH([100, 8, 5, 4, 3]) === 4);

check("fmtCompact k", Model.fmtCompact(1500) === "1.5k", `got ${Model.fmtCompact(1500)}`);
check("fmtCompact M", Model.fmtCompact(2300000) === "2.3M", `got ${Model.fmtCompact(2300000)}`);
check("fmtInt commas", Model.fmtInt(987654) === "987,654");

if (failed) {
  console.log(`\n${failed} test(s) FAILED`);
  process.exit(1);
}
console.log("\nmodel tests: ALL PASS");
