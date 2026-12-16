// Client-side parser parity test (same assertions as test_parser.py): node test_parser_client.js
"use strict";
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const html = fs.readFileSync(path.join(__dirname, "fixtures", "sample_profile.html"), "utf8");
const dom = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only" });
// parser.js attaches ScholarParse to window when window exists
dom.window.eval(fs.readFileSync(path.join(__dirname, "parser.js"), "utf8"));
const parse = dom.window.ScholarParse.parseProfile;

const p = parse(html);

let failed = 0;
function check(label, cond, extra = "") {
  if (cond) console.log(`  ok  ${label}`);
  else { failed++; console.log(`FAIL  ${label} ${extra}`); }
}

check("name", p.name === "Dr. Ada Q. Example", JSON.stringify(p.name));
check("affiliation strips 'Verified email at' + Homepage", p.affiliation === "example.edu", JSON.stringify(p.affiliation));
check("interests (3, deduped)", p.interests.length === 3 && p.interests[0] === "machine learning", JSON.stringify(p.interests));

const m = p.metrics;
check("citations all/since", m.citations?.all === 9876 && m.citations?.since === 4321, JSON.stringify(m.citations));
check("h-index all/since", m.h_index?.all === 42 && m.h_index?.since === 28, JSON.stringify(m.h_index));
check("i10 all", m.i10_index?.all === 77, JSON.stringify(m.i10_index));
check("views all", m.views?.all === 50123, JSON.stringify(m.views));

check("6 papers (7 rows, 1899 dropped)", p.papers.length === 6, `got ${p.papers.length}`);
check("no pre-1950 papers", p.papers.every((x) => !(x.year > 0 && x.year < 1950)), JSON.stringify(p.papers.filter((x) => x.year > 0 && x.year < 1950)));
const byTitle = Object.fromEntries(p.papers.map((x) => [x.title, x]));
const f = byTitle["Forecasting h-index growth under linear citation regimes"];
check("paper1 year+cites", f && f.year === 2021 && f.citations === 1234, JSON.stringify(f));
check("paper1 authors", f && f.authors === "A. Example, B. Author", f && f.authors);
check("paper1 venue", f && f.venue.includes("Journal of Scientometrics"), f && f.venue);
const z = byTitle["A brand-new preprint nobody has cited yet"];
check("zero-cite paper", z && z.year === 2026 && z.citations === 0, JSON.stringify(z));
const o = byTitle["Old work with zero citations"];
check("old zero-cite paper", o && o.year === 2010 && o.citations === 0, JSON.stringify(o));
const h = byTitle["h-index crossover dynamics"];
check("paper5 year+cites", h && h.year === 2012 && h.citations === 2345, JSON.stringify(h));

// Real archived Scholar profile (Wayback) — guards against fixture drift.
const realHtml = fs.readFileSync(path.join(__dirname, "fixtures", "real_profile_wayback.html"), "utf8");
const rp = parse(realHtml);
check("real: name", rp.name === "Matthew J. Robbins", JSON.stringify(rp.name));
check("real: citations 1192", rp.metrics.citations?.all === 1192, JSON.stringify(rp.metrics.citations));
check("real: h-index 20", rp.metrics.h_index?.all === 20, JSON.stringify(rp.metrics.h_index));
check("real: i10 32", rp.metrics.i10_index?.all === 32, JSON.stringify(rp.metrics.i10_index));
check("real: 20 papers", rp.papers.length === 20, `got ${rp.papers.length}`);
check("real: no pre-1950", rp.papers.every((x) => !(x.year > 0 && x.year < 1950)), JSON.stringify(rp.papers.filter((x) => x.year > 0 && x.year < 1950)));
check("real: authors parsed", Boolean(rp.papers[0] && rp.papers[0].authors), JSON.stringify(rp.papers[0] && rp.papers[0].authors));

// garbage input must not throw and must come back empty
const g = parse("<html><body><p>hello</p></body></html>");
check("garbage -> no name/papers", !g.name && g.papers.length === 0, JSON.stringify(g));

if (failed) {
  console.log(`\n${failed} test(s) FAILED`);
  process.exit(1);
}
console.log("\nclient parser tests: ALL PASS");
