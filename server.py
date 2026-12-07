#!/usr/bin/env python3
"""
Scholar Future — predict citation counts & h-index trajectories from Google Scholar profiles.

Endpoints
  GET  /api/profile?user=<id-or-profile-url>   fetch + parse a Google Scholar profile
  POST /api/parse      {"html": "..."}         parse pasted profile HTML (works when Scholar blocks the server IP)
  GET  /api/health                           liveness probe
  GET  /*                                     static files from ./static

Run:  python3 server.py     (PORT env var, default 8765)
"""
from __future__ import annotations

import json
import mimetypes
import os
import random
import re
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
STATIC = ROOT  # site lives at repo root so GitHub Pages serves the same files
PORT = int(os.environ.get("PORT", "8765"))

USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64; rv:124.0) Gecko/20100101 Firefox/124.0",
]

MAX_PAGES = 10          # up to 1000 papers
PAGE_SIZE = 100
CACHE_TTL = 600         # seconds

_cache: dict[str, tuple[float, dict]] = {}
_cache_lock = threading.Lock()


class FetchError(Exception):
    def __init__(self, code: str, message: str, hint: str = ""):
        super().__init__(message)
        self.code = code
        self.message = message
        self.hint = hint


def extract_user_id(raw: str) -> str | None:
    """Accept a bare Scholar user id or any URL containing ?user=..."""
    raw = (raw or "").strip()
    if not raw:
        return None
    m = re.search(r"[?&]user=([A-Za-z0-9_-]+)", raw)
    if m:
        return m.group(1)
    if re.fullmatch(r"[A-Za-z0-9_-]{4,64}", raw):
        return raw
    return None


def _int(text) -> int:
    digits = re.sub(r"[^\d]", "", text or "")
    return int(digits) if digits else 0


def parse_profile(doc: str) -> dict:
    """Parse a Google Scholar citations page (works for overview and list_works pages)."""
    soup = BeautifulSoup(doc, "html.parser")

    name_el = soup.select_one("#gsc_prf_in")
    name = name_el.get_text(" ", strip=True) if name_el else None

    aff_el = soup.select_one("#gsc_prf_ivh")
    affiliation = aff_el.get_text(" ", strip=True) if aff_el else None
    if affiliation:
        affiliation = re.sub(r"^Verified email at\s*", "", affiliation, flags=re.I)
        affiliation = re.sub(r"\s*[-–—]\s*Homepage\s*$", "", affiliation, flags=re.I)
        affiliation = affiliation.strip(" -–—|") or None

    interests: list[str] = []
    for a in soup.select("a.gsc_prf_ila, .gsc_prf_il a"):
        t = a.get_text(strip=True)
        if t and t not in interests:
            interests.append(t)

    # Metrics table: rows "Citations / h-index / i10-index / Views" × "All / Since YYYY"
    metrics: dict[str, dict] = {}
    for tr in soup.select("#gsc_rsb_st tr"):
        first = tr.find(["th", "td"])
        tds = tr.find_all("td")
        if first is None or not tds or first.name != "th":
            continue
        label = first.get_text(" ", strip=True).lower()
        if "citation" in label:
            key = "citations"
        elif label.startswith("h") and "index" in label:
            key = "h_index"
        elif "i10" in label:
            key = "i10_index"
        elif "view" in label:
            key = "views"
        else:
            key = re.sub(r"\W+", "_", label).strip("_")
        vals = [_int(td.get_text(" ", strip=True)) for td in tds]
        if key and vals:
            metrics[key] = {
                "all": vals[0],
                "since": vals[1] if len(vals) > 1 else None,
            }

    # Works table
    papers: list[dict] = []
    for row in soup.select(".gsc_a_tr"):
        tcell = row.select_one(".gsc_a_t")
        if tcell is None:
            continue
        a = tcell.find("a")  # title anchor comes first in the DOM
        title = a.get_text(" ", strip=True) if a else ""
        if not title:
            title = tcell.get_text(" ", strip=True)[:300]
        auth = row.select_one(".gsc_a_t1")
        venue = row.select_one(".gsc_a_v")
        yel = row.select_one(".gsc_a_y")
        year = _int(yel.get_text(" ", strip=True)) if yel else 0
        cel = row.select_one(".gsc_a_c")
        cites = 0
        if cel is not None:
            link = cel.select_one("a.gsc_a_ac") or cel.select_one("a")
            if link is not None:
                cites = _int(link.get_text(" ", strip=True))
        papers.append({
            "title": title,
            "authors": auth.get_text(" ", strip=True) if auth else "",
            "venue": venue.get_text(" ", strip=True) if venue else "",
            "year": year,
            "citations": cites,
        })

    return {
        "name": name,
        "affiliation": affiliation,
        "interests": interests,
        "metrics": metrics,
        "papers": papers,
    }


_BLOCK_MARKERS = (
    "automated queries",
    "unusual traffic",
    "our systems have detected",
    "please show you're not a robot",
)


def fetch_profile(user_id: str) -> dict:
    """Fetch a Scholar profile, paginating through the works list."""
    sess = requests.Session()
    papers: list[dict] = []
    meta: dict = {}
    partial = False

    for page in range(MAX_PAGES):
        url = (
            f"https://scholar.google.com/citations?user={quote(user_id)}"
            f"&hl=en&cstart={page * PAGE_SIZE}&pagesize={PAGE_SIZE}"
        )
        headers = {
            "User-Agent": random.choice(USER_AGENTS),
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        }
        try:
            r = sess.get(url, headers=headers, timeout=(8, 20), allow_redirects=True)
        except requests.RequestException as e:
            if page == 0:
                raise FetchError(
                    "network",
                    f"Could not reach scholar.google.com ({e.__class__.__name__}).",
                    "Check your internet connection, or paste the profile HTML instead.",
                )
            partial = True
            break

        final = r.url or ""
        body = r.text or ""
        lowered = body[:12000].lower()
        blocked = (
            "accounts.google.com" in final
            or "/sorry/" in final
            or r.status_code in (401, 403, 429)
            or any(m in lowered for m in _BLOCK_MARKERS)
        )
        if blocked:
            if page == 0:
                raise FetchError(
                    "blocked",
                    "Google Scholar is blocking automated requests from this server's IP.",
                    "Scholar commonly blocks cloud/datacenter IPs. Options: "
                    "(1) run this app on your own computer, "
                    "(2) open your profile in a browser and paste the page HTML, or "
                    "(3) paste a paper list manually.",
                )
            partial = True
            break

        if r.status_code != 200:
            if page == 0:
                raise FetchError("http", f"Google Scholar returned HTTP {r.status_code}.", "Try again in a minute.")
            partial = True
            break

        data = parse_profile(body)
        if page == 0:
            if not data.get("papers") and not data.get("name"):
                raise FetchError(
                    "not_found",
                    f"No Google Scholar profile found for user “{user_id}”.",
                    "The ID comes from the profile URL: scholar.google.com/citations?user=XXXXXXXXXXXX",
                )
            meta = data

        got = data.get("papers") or []
        if not got:
            break
        papers.extend(got)
        if len(got) < PAGE_SIZE:
            break
        time.sleep(0.8 + random.random() * 0.7)

    # de-duplicate across page boundaries
    seen: set[tuple] = set()
    uniq: list[dict] = []
    for p in papers:
        k = (p["title"].lower(), p["year"], p["citations"])
        if k in seen:
            continue
        seen.add(k)
        uniq.append(p)

    result = {
        **meta,
        "ok": True,
        "source": "google_scholar",
        "user": user_id,
        "papers": uniq,
        "metrics": meta.get("metrics") or {},
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "truncated": len(uniq) >= MAX_PAGES * PAGE_SIZE,
    }
    if partial:
        result["warning"] = "Scholar stopped responding mid-pagination; some papers may be missing."
    return result


def handle_profile(user_raw: str) -> dict:
    user_id = extract_user_id(user_raw)
    if not user_id:
        raise FetchError(
            "bad_request",
            "Couldn't read a Scholar user ID from that input.",
            "Paste a profile URL like https://scholar.google.com/citations?user=AbCdEfGhAAAAAJ or the bare ID.",
        )
    now = time.time()
    with _cache_lock:
        hit = _cache.get(user_id)
        if hit and now - hit[0] < CACHE_TTL:
            return {**hit[1], "cached": True}
    data = fetch_profile(user_id)
    with _cache_lock:
        _cache[user_id] = (now, data)
    return data


class Handler(BaseHTTPRequestHandler):
    server_version = "ScholarFuture/1.0"

    # ---------- helpers ----------
    def _json(self, obj, status: int = 200):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _serve_static(self, path: str):
        if path in ("/", ""):
            path = "/index.html"
        rel = path.lstrip("/")
        # never serve dotfiles/dirs (.git, .nojekyll, …)
        if any(part.startswith(".") for part in Path(rel).parts):
            self.send_error(404, "Not found")
            return
        target = (STATIC / rel).resolve()
        if not str(target).startswith(str(STATIC.resolve())) or not target.is_file():
            self.send_error(404, "Not found")
            return
        data = target.read_bytes()
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if target.suffix == ".js":
            ctype = "text/javascript; charset=utf-8"
        elif target.suffix == ".css":
            ctype = "text/css; charset=utf-8"
        elif target.suffix == ".html":
            ctype = "text/html; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # ---------- verbs ----------
    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path == "/api/health":
            self._json({"ok": True, "time": datetime.now(timezone.utc).isoformat(timespec="seconds")})
            return
        if u.path == "/api/profile":
            user = (qs.get("user") or [""])[0]
            try:
                data = handle_profile(user)
                self._json(data)
            except FetchError as e:
                status = 400 if e.code == "bad_request" else 404 if e.code == "not_found" else 502
                self._json({"ok": False, "code": e.code, "error": e.message, "hint": e.hint}, status)
            except Exception as e:  # noqa: BLE001
                self._json({"ok": False, "code": "server", "error": f"Unexpected error: {e}", "hint": ""}, 500)
            return
        self._serve_static(u.path)

    def do_POST(self):
        u = urlparse(self.path)
        if u.path == "/api/parse":
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = 0
            if length <= 0 or length > 8 * 1024 * 1024:
                self._json({"ok": False, "code": "bad_request", "error": "Body missing or too large (max 8 MB)."}, 400)
                return
            raw = self.rfile.read(length)
            try:
                payload = json.loads(raw.decode("utf-8", errors="replace"))
                html = payload.get("html") or ""
            except (json.JSONDecodeError, AttributeError):
                html = ""
            if not html.strip():
                self._json({"ok": False, "code": "bad_request", "error": "No HTML provided."}, 400)
                return
            try:
                parsed = parse_profile(html)
                if not parsed.get("papers") and not parsed.get("name"):
                    self._json({
                        "ok": False,
                        "code": "parse",
                        "error": "That HTML doesn't look like a Google Scholar profile page.",
                        "hint": "Open your profile at scholar.google.com/citations?user=… in a browser, "
                                "select-all and copy, then paste the page source (or save the page and load the .html file).",
                    }, 422)
                    return
                self._json({
                    **parsed,
                    "ok": True,
                    "source": "pasted_html",
                    "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                })
            except Exception as e:  # noqa: BLE001
                self._json({"ok": False, "code": "parse", "error": f"Failed to parse HTML: {e}", "hint": ""}, 422)
            return
        self.send_error(404, "Not found")

    def log_message(self, fmt, *args):
        print(f"[{self.log_date_time_string()}] {fmt % args}")


def main():
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    print(f"Scholar Future running on http://0.0.0.0:{PORT}  (static: {STATIC})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nbye")


if __name__ == "__main__":
    main()
