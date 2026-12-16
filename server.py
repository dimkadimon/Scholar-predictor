#!/usr/bin/env python3
"""
Scholar Future — predict citation counts & h-index trajectories from Google Scholar profiles.

Endpoints
  GET  /api/profile?user=<id-or-profile-url>   fetch + parse a Google Scholar profile
  POST /api/parse      {"html": "..."}         parse pasted profile HTML (works when Scholar blocks the server IP)
  GET  /api/health                           liveness probe
  GET  /*                                     static files from the repo root

Zero third-party dependencies: standard library only (html.parser + urllib).
Run:  python3 server.py     (PORT env var, default 8765)
"""
from __future__ import annotations

import http.cookiejar
import json
import mimetypes
import os
import random
import re
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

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


# --------------------------------------------------------------------------
# Minimal HTML tree (replaces BeautifulSoup — stdlib only)
# --------------------------------------------------------------------------
_VOID = {
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
}


class El:
    __slots__ = ("tag", "attrs", "children", "parent")

    def __init__(self, tag: str, attrs=None, parent: "El | None" = None):
        self.tag = tag
        self.attrs = dict(attrs or [])
        self.children: list = []   # El nodes and str text
        self.parent = parent

    @property
    def classes(self) -> set:
        return set((self.attrs.get("class") or "").split())

    def descendants(self):
        """All descendant elements in document order (excludes self)."""
        stack = list(reversed(self.children))
        while stack:
            node = stack.pop()
            if isinstance(node, El):
                yield node
                stack.extend(reversed(node.children))

    def find_all(self, tag=None, class_=None):
        """All descendants matching tag (str or collection) and/or exact class token."""
        if tag is not None and not isinstance(tag, (list, tuple, set, frozenset)):
            tag = (tag,)
        out = []
        for el in self.descendants():
            if tag is not None and el.tag not in tag:
                continue
            if class_ is not None and class_ not in el.classes:
                continue
            out.append(el)
        return out

    def find(self, tag=None, class_=None, id_=None):
        """First descendant matching the given filters."""
        if tag is not None and not isinstance(tag, (list, tuple, set, frozenset)):
            tag = (tag,)
        for el in self.descendants():
            if tag is not None and el.tag not in tag:
                continue
            if class_ is not None and class_ not in el.classes:
                continue
            if id_ is not None and el.attrs.get("id") != id_:
                continue
            return el
        return None

    def text(self, sep: str = " ", strip: bool = True) -> str:
        parts: list[str] = []
        stack = [self]
        while stack:
            node = stack.pop()
            for c in reversed(node.children):
                if isinstance(c, El):
                    stack.append(c)
                else:
                    parts.append(c)
        if strip:
            parts = [p.strip() for p in parts if p.strip()]
        else:
            parts = [p for p in parts if p]
        return sep.join(parts)


class _TreeBuilder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = El("[document]")
        self.stack: list[El] = [self.root]

    def handle_starttag(self, tag, attrs):
        node = El(tag, attrs, self.stack[-1])
        self.stack[-1].children.append(node)
        if tag not in _VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        node = El(tag, attrs, self.stack[-1])
        self.stack[-1].children.append(node)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if data:
            self.stack[-1].children.append(data)


def _parse_tree(doc: str) -> El:
    builder = _TreeBuilder()
    builder.feed(doc)
    builder.close()
    return builder.root


# --------------------------------------------------------------------------
# Domain helpers
# --------------------------------------------------------------------------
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
    root = _parse_tree(doc)

    name_el = root.find(id_="gsc_prf_in")
    name = name_el.text(" ", strip=True) if name_el else None

    aff_el = root.find(id_="gsc_prf_ivh")
    affiliation = aff_el.text(" ", strip=True) if aff_el else None
    if affiliation:
        affiliation = re.sub(r"^Verified email at\s*", "", affiliation, flags=re.I)
        affiliation = re.sub(r"\s*[-–—]\s*Homepage\s*$", "", affiliation, flags=re.I)
        affiliation = affiliation.strip(" -–—|") or None

    # a.gsc_prf_ila  OR  a descendants of .gsc_prf_il  (union, document order)
    interests: list[str] = []
    seen: set[int] = set()
    for a in root.find_all("a"):
        match = "gsc_prf_ila" in a.classes
        if not match:
            p = a.parent
            while p is not None:
                if "gsc_prf_il" in p.classes:
                    match = True
                    break
                p = p.parent
        if not match or id(a) in seen:
            continue
        seen.add(id(a))
        t = a.text("", strip=True)
        if t and t not in interests:
            interests.append(t)

    # Metrics table: rows "Citations / h-index / i10-index / Views" × "All / Since YYYY"
    metrics: dict[str, dict] = {}
    st = root.find(id_="gsc_rsb_st")
    for tr in (st.find_all("tr") if st else []):
        cells = tr.find_all(("th", "td"))
        # Data rows: label cell + value cells. Real Scholar uses <td> for the
        # label cell (older fixtures used <th>); header rows are all <th>.
        if len(cells) < 2 or all(c.tag == "th" for c in cells):
            continue
        label = cells[0].text(" ", strip=True).lower()
        if not label:
            continue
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
        vals = [_int(c.text(" ", strip=True)) for c in cells[1:]]
        if key and vals:
            metrics[key] = {
                "all": vals[0],
                "since": vals[1] if len(vals) > 1 else None,
            }

    # Works table
    papers: list[dict] = []
    for row in root.find_all(class_="gsc_a_tr"):
        tcell = row.find(class_="gsc_a_t")
        if tcell is None:
            continue
        a = tcell.find("a")  # title anchor comes first in the DOM
        title = a.text(" ", strip=True) if a else ""
        if not title:
            title = tcell.text(" ", strip=True)[:300]
        # Real Scholar renders authors/venue as two .gs_gray divs
        # (.gsc_a_t1/.gsc_a_v were fixture-only markup).
        grays = row.find_all(class_="gs_gray")
        auth = grays[0] if grays else row.find(class_="gsc_a_t1")
        venue = grays[1] if len(grays) > 1 else row.find(class_="gsc_a_v")
        yel = row.find(class_="gsc_a_y")
        year = _int(yel.text(" ", strip=True)) if yel else 0
        if 0 < year < 1950:
            continue  # drop pre-1950 / invalid legacy dates
        cel = row.find(class_="gsc_a_c")
        cites = 0
        if cel is not None:
            link = cel.find(class_="gsc_a_ac") or cel.find("a")
            if link is not None:
                cites = _int(link.text(" ", strip=True))
        papers.append({
            "title": title,
            "authors": auth.text(" ", strip=True) if auth else "",
            "venue": venue.text(" ", strip=True) if venue else "",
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
    cookies = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookies))
    papers: list[dict] = []
    meta: dict = {}
    partial = False

    for page in range(MAX_PAGES):
        url = (
            f"https://scholar.google.com/citations?user={quote(user_id)}"
            f"&hl=en&cstart={page * PAGE_SIZE}&pagesize={PAGE_SIZE}"
        )
        req = urllib.request.Request(url, headers={
            "User-Agent": random.choice(USER_AGENTS),
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        })
        try:
            resp = opener.open(req, timeout=20)
        except urllib.error.HTTPError as e:
            resp = e
        except Exception as e:  # noqa: BLE001 — any network-level failure
            if page == 0:
                raise FetchError(
                    "network",
                    f"Could not reach scholar.google.com ({e.__class__.__name__}).",
                    "Check your internet connection, or paste the profile HTML instead.",
                )
            partial = True
            break

        try:
            status = getattr(resp, "status", None) or resp.getcode() or 0
            final = resp.geturl() or ""
            charset = "utf-8"
            if getattr(resp, "headers", None) is not None:
                charset = resp.headers.get_content_charset() or "utf-8"
            body = resp.read().decode(charset, errors="replace")
        except Exception:  # noqa: BLE001 — connection died mid-read
            if page == 0:
                raise FetchError(
                    "network",
                    "Connection to scholar.google.com dropped while reading the response.",
                    "Try again, or paste the profile HTML instead.",
                )
            partial = True
            break

        lowered = body[:12000].lower()
        # Google's front-end error page ("Error 404 (Not Found)!!1") is what
        # blocked IPs get for profile URLs — not Scholar's own "Profile not found".
        google_error_page = status == 404 and "error 404" in lowered and "not found" in lowered
        profile_missing = (
            "profile not found" in lowered
            or "specified profile does not exist" in lowered
            or "cannot find the requested profile" in lowered
        )
        blocked = (
            "accounts.google.com" in final
            or "/sorry/" in final
            or status in (401, 403, 429)
            or google_error_page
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

        if status != 200:
            if page == 0 and status == 404 and profile_missing:
                raise FetchError(
                    "not_found",
                    f"No Google Scholar profile found for user “{user_id}”.",
                    "The ID comes from the profile URL: scholar.google.com/citations?user=XXXXXXXXXXXX",
                )
            if page == 0:
                raise FetchError("http", f"Google Scholar returned HTTP {status}.", "Try again in a minute.")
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
    seen_keys: set[tuple] = set()
    uniq: list[dict] = []
    for p in papers:
        k = (p["title"].lower(), p["year"], p["citations"])
        if k in seen_keys:
            continue
        seen_keys.add(k)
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
