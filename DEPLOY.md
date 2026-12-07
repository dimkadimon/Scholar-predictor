# Deploying with live Google Scholar access

GitHub Pages (https://dimkadimon.github.io/Scholar-predictor/) is **static**: it
cannot call Google Scholar server-side. For live profile fetches you need to run
`server.py` on a host whose network Google Scholar accepts.

**Why this matters:** Google Scholar blocks many datacenter IPs (it redirects
them to a sign-in page). This sandbox's IP is blocked, as are several common
CORS proxies. Residential IPs and many (not all) VPS providers work. The only
way to know is to test from the target host — see the preflight check below.

## Preflight check (run this first on any candidate host)

With the site files on the host and `server.py` running:

```bash
curl -s 'http://localhost:8765/api/profile?user=JicwHgAAAAAJ&hl=en' | head -c 300
```

* `"status": "ok"` with a name and papers → **this host works**, deploy here.
* `"status": "blocked"` → Scholar refuses this IP. Try another provider or
  Option A (your own computer).

The same check against the public URL after deployment:

```bash
curl -s 'https://YOUR-HOST/api/profile?user=JicwHgAAAAAJ&hl=en' | python3 -m json.tool | head
```

## Option A — your own computer (most reliable)

Home/residential IPs are the least likely to be blocked.

```bash
python3 server.py                 # serves on 0.0.0.0:8765 (PORT=8765 to change)
curl -s 'http://localhost:8765/api/profile?user=JicwHgAAAAAJ' | head -c 300
```

To make it reachable from the internet, put a tunnel in front:

```bash
# Cloudflare tunnel (free, gives you a stable https URL)
cloudflared tunnel --url http://localhost:8765

# or ngrok
ngrok http 8765
```

Open the printed URL on your phone — Fetch works from there.

## Option B — any Linux VPS you have

```bash
# from your computer
rsync -a --exclude node_modules --exclude .git ./ user@YOUR-VPS:~/scholar-predictor/
ssh user@YOUR-VPS 'cd ~/scholar-predictor && nohup python3 server.py > server.log 2>&1 &'
ssh user@YOUR-VPS "curl -s 'http://localhost:8765/api/profile?user=JicwHgAAAAAJ' | head -c 300"
```

If the last command says `blocked`, this provider's IP is blocked — pick
another (see notes below) or use Option A.

### systemd service (persists across reboots)

```ini
# /etc/systemd/system/scholar.service
[Unit]
Description=Scholar predictor
After=network.target

[Service]
WorkingDirectory=/opt/scholar-predictor
ExecStart=/usr/bin/python3 /opt/scholar-predictor/server.py
Environment=PORT=8765
Restart=on-failure
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now scholar
```

## Option C — Docker

```bash
docker build -t scholar-predictor .
docker run -d -p 8765:8765 --name scholar scholar-predictor
curl -s 'http://localhost:8765/api/profile?user=JicwHgAAAAAJ' | head -c 300
```

## Provider notes (based on this project's testing, Dec 2026)

* **Blocked from this sandbox** (major cloud/datacenter range): direct
  Scholar fetch → sign-in redirect. Same for the CORS proxies tested
  (allorigins, codetabs, corsproxy.io, jina reader, …).
* **GitHub Pages**: static only — by design, no server-side fetch.
* **Residential connections (your home)**: usually work — this is the
  highest-probability option.
* **VPS providers**: mixed. Always run the preflight check before
  committing to one. If blocked, the fix is a different IP range, not
  a code change — `server.py` already reports `"status": "blocked"` with
  a hint when this happens.

## After deployment

1. Preflight check passes (`"status": "ok"`).
2. Open the site, paste a Scholar profile URL, press **Fetch** — data should
   populate (not the "blocked" banner).
3. If you also want GitHub Pages kept in sync: `git push origin main`
   redeploys it automatically; it remains the paste-HTML/demo fallback.
