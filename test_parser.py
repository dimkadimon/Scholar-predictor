#!/usr/bin/env python3
"""Parser unit test against the fixture Scholar profile page."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from server import parse_profile, extract_user_id  # noqa: E402

html = Path(__file__).parent.joinpath("fixtures/sample_profile.html").read_text(encoding="utf-8")
p = parse_profile(html)

assert p["name"] == "Dr. Ada Q. Example", p["name"]
# "Verified email at" prefix is stripped for display; domain remains
assert p["affiliation"] == "example.edu", repr(p["affiliation"])
assert "machine learning" in p["interests"] and len(p["interests"]) == 3, p["interests"]

m = p["metrics"]
assert m["citations"]["all"] == 9876, m
assert m["citations"]["since"] == 4321, m
assert m["h_index"]["all"] == 42, m
assert m["h_index"]["since"] == 28, m
assert m["i10_index"]["all"] == 77, m
assert m["views"]["all"] == 50123, m

papers = p["papers"]
assert len(papers) == 6, len(papers)  # fixture has 7 rows; the 1899 paper must be dropped
assert not any(0 < x["year"] < 1950 for x in papers), [x for x in papers if 0 < x["year"] < 1950]

by_title = {x["title"]: x for x in papers}
f = by_title["Forecasting h-index growth under linear citation regimes"]
assert f["year"] == 2021 and f["citations"] == 1234, f
assert f["authors"] == "A. Example, B. Author", f["authors"]
assert "Journal of Scientometrics" in f["venue"], f["venue"]

z = by_title["A brand-new preprint nobody has cited yet"]
assert z["year"] == 2026 and z["citations"] == 0, z

o = by_title["Old work with zero citations"]
assert o["year"] == 2010 and o["citations"] == 0, o

h = by_title["h-index crossover dynamics"]
assert h["year"] == 2012 and h["citations"] == 2345, h

# Real archived Scholar profile (Wayback snapshot) — guards against fixture
# drift: the fixture once used markup real pages don't have (th metric labels,
# gsc_a_t1/gsc_a_v author cells), so tests passed while live fetches showed "–".
real_html = Path(__file__).parent.joinpath("fixtures/real_profile_wayback.html").read_text(encoding="utf-8")
rp = parse_profile(real_html)
assert rp["name"] == "Matthew J. Robbins", rp["name"]
rm = rp["metrics"]
assert rm.get("citations", {}).get("all") == 1192, rm
assert rm.get("h_index", {}).get("all") == 20, rm
assert rm.get("i10_index", {}).get("all") == 32, rm
assert len(rp["papers"]) == 20, len(rp["papers"])
assert not any(0 < x["year"] < 1950 for x in rp["papers"]), [x for x in rp["papers"] if 0 < x["year"] < 1950]
assert rp["papers"][0]["title"], rp["papers"][0]
assert rp["papers"][0]["authors"], rp["papers"][0]  # gs_gray authors must parse

# user-id extraction
assert extract_user_id("JicwHgAAAAAJ") == "JicwHgAAAAAJ"
assert extract_user_id("https://scholar.google.com/citations?user=JicwHgAAAAAJ&hl=en") == "JicwHgAAAAAJ"
assert extract_user_id("scholar.google.com/citations?user=AbC_123&oi=ao") == "AbC_123"
assert extract_user_id("not a profile") is None
assert extract_user_id("") is None

print("parser tests: ALL PASS")
