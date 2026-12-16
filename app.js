"use strict";
/* Scholar Future — UI orchestration (works with or without the Python backend). */
(() => {
  const COLORS = { A: "#4f46e5", B: "#ea580c" };
  const SRC_LABEL = {
    google_scholar: "Google Scholar",
    pasted_html: "Pasted HTML",
    manual: "Manual list",
    demo: "Demo data",
  };
  const STATIC_MSG =
    `<b>Static hosting detected (GitHub Pages).</b> Direct Scholar fetch needs a backend, so use the alternatives: ` +
    `<b>paste profile HTML</b> or <b>load a saved .html file</b> (parsed right in your browser), paste a paper list, ` +
    `or use the demo. The Fetch button will also try public mirrors best-effort.`;
  const DEMO_MSG =
    `<b>Demo pair loaded</b> — two fictional researchers. Replace them with real Google Scholar profiles above, ` +
    `or paste profile HTML / a paper list.`;

  const state = {
    mode: "compare", // 'compare' | 'single'
    horizon: 10,
    rateMode: "mean",
    pubOverride: null,
    staticMode: false,
    people: { A: null, B: null }, // {profile, model}
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = Charts.esc;

  const activeSlots = () => (state.mode === "single" ? ["A"] : ["A", "B"]);

  function slotEl(slot) {
    return $(`.person[data-slot="${slot}"]`);
  }
  function field(slot, name) {
    return $(`[data-field="${name}"]`, slotEl(slot));
  }

  /* ---------------- banner ---------------- */
  function banner(kind, html) {
    const el = $("#banner");
    if (!html) { el.hidden = true; return; }
    el.className = `banner ${kind}`;
    el.innerHTML = `${html}<button aria-label="Dismiss">✕</button>`;
    el.querySelector("button").onclick = () => (el.hidden = true);
    el.hidden = false;
  }

  /* ---------------- status ---------------- */
  function setStatus(slot, cls, html) {
    const el = field(slot, "status");
    el.className = `status ${cls || ""}`;
    el.innerHTML = html || "";
  }

  /* ---------------- profile → card ---------------- */
  function renderCard(slot) {
    const p = state.people[slot];
    const nameEl = field(slot, "name");
    const affEl = field(slot, "aff");
    const srcEl = field(slot, "src");
    const statsEl = field(slot, "stats");
    const paramsEl = field(slot, "params");
    const removeBtn = field(slot, "remove");

    if (!p || !p.profile) {
      nameEl.textContent = slot === "A" ? "Person A" : "Person B";
      affEl.textContent = "";
      srcEl.hidden = true;
      statsEl.hidden = true;
      paramsEl.hidden = true;
      removeBtn.hidden = true;
      return;
    }

    const { profile, model } = p;
    nameEl.textContent = profile.name || "(unnamed profile)";
    affEl.textContent = [profile.affiliation, (profile.interests || []).join(", ")]
      .filter(Boolean)
      .join(" · ");

    const src = profile.source || "manual";
    srcEl.textContent = SRC_LABEL[src] || src;
    srcEl.className = `src-chip ${src}`;
    srcEl.hidden = false;

    const m = profile.metrics || {};
    const set = (k, v) => ($(`[data-stat="${k}"]`, statsEl).textContent = v);
    set("citations", m.citations?.all != null ? Model.fmtInt(m.citations.all) : "–");
    set("h", m.h_index?.all ?? "–");
    set("i10", m.i10_index?.all ?? "–");
    set("papers", profile.papers?.length ?? "–");
    statsEl.hidden = false;

    if (model) {
      paramsEl.innerHTML =
        `Model: career since <b>${model.firstYear}</b> · ` +
        `<b>${model.pubRate.toFixed(1)}</b> papers/yr · ` +
        `new-paper rate <b>${Model.fmtInt(model.rateNew)}</b> cites/yr (${model.rateNewMode}) · ` +
        `<b>${model.nFuture}</b> papers projected over ${state.horizon}y`;
      paramsEl.hidden = false;
    } else {
      paramsEl.hidden = true;
    }
    removeBtn.hidden = false;
  }

  /* ---------------- rebuild models ---------------- */
  function rebuild() {
    const t0 = Model.fractionalYear();
    for (const slot of ["A", "B"]) {
      const p = state.people[slot];
      if (!p) continue;
      p.model = p.profile?.papers?.length
        ? Model.buildModel(p.profile.papers, {
            t0,
            horizon: state.horizon,
            rateNewMode: state.rateMode,
            pubRateOverride: state.pubOverride,
          })
        : null;
    }
  }

  /* ---------------- charts ---------------- */
  function legendHtml() {
    const parts = [];
    for (const slot of activeSlots()) {
      const p = state.people[slot];
      if (!p?.model) continue;
      const nm = p.profile.name || slot;
      parts.push(
        `<span class="lg"><i style="border-color:${COLORS[slot]}"></i>${esc(nm)}</span>` +
          `<span class="lg"><i class="dash" style="border-color:${COLORS[slot]}"></i>proj.</span>`
      );
    }
    return parts.join("");
  }

  function renderCharts() {
    const t0 = Model.fractionalYear();
    const series = [];
    for (const slot of activeSlots()) {
      const p = state.people[slot];
      if (!p?.model) continue;
      series.push({
        name: p.profile.name || slot,
        color: COLORS[slot],
        points: p.model.series,
      });
    }
    $("#legend-citations").innerHTML = legendHtml();
    $("#legend-h").innerHTML = legendHtml();
    Charts.render($("#chart-citations"), {
      series, metric: "citations", nowT: t0, yFmt: Model.fmtCompact, height: 340,
    });
    Charts.render($("#chart-h"), {
      series, metric: "h", nowT: t0, yFmt: (v) => String(Math.round(v)), height: 340,
    });
  }

  /* ---------------- forecast table ---------------- */
  function renderTable() {
    const thead = $("#forecast thead");
    const tbody = $("#forecast tbody");
    const slots = activeSlots();
    const models = Object.fromEntries(slots.map((s) => [s, state.people[s]?.model || null]));
    if (!slots.some((s) => models[s])) {
      thead.innerHTML = "";
      tbody.innerHTML = `<tr><td class="muted">No profiles loaded.</td></tr>`;
      return;
    }

    const t0 = Model.fractionalYear();
    // Milestone years: 1, 2, 5, 10 (always up to the fixed +10y horizon)
    const offsets = [1, 2, 5, 10];
    const single = state.mode === "single";

    let head = `<tr><th>When</th>`;
    for (const s of slots) {
      if (!models[s]) continue;
      head += single
        ? `<th class="grp-${s}">Citations</th><th class="grp-${s}">h-index</th>`
        : `<th class="grp-${s}">${s} citations</th><th class="grp-${s}">${s} h</th>`;
    }
    head += `</tr>`;
    thead.innerHTML = head;

    const rows = [];
    const fmtRow = (label, t, cls = "") => {
      let r = `<tr class="${cls}"><td>${label}</td>`;
      for (const s of slots) {
        const m = models[s];
        if (!m) continue;
        r += `<td class="grp-${s}">${Model.fmtInt(m.citationsAt(t))}</td><td class="grp-${s}">${m.hAt(t)}</td>`;
      }
      return r + `</tr>`;
    };
    rows.push(fmtRow("Now", t0, "now-row"));
    for (const o of offsets) rows.push(fmtRow(`+${o} yr (${Math.round(t0 + o)})`, t0 + o));
    tbody.innerHTML = rows.join("");
  }

  /* ---------------- insights ---------------- */
  function findCrossing(fA, fB, t0, t1) {
    let prev = fA(t0) - fB(t0);
    if (prev === 0) return null;
    const s = 0.1;
    for (let t = t0 + s; t <= t1; t += s) {
      const d = fA(t) - fB(t);
      if (d !== 0 && Math.sign(d) !== Math.sign(prev)) {
        return { t: t - s * (d / (d - prev)), winner: d > 0 ? "A" : "B" };
      }
      prev = d;
    }
    return null;
  }

  function nextMilestone(v) {
    if (v <= 0) return 10;
    const mag = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / mag;
    const step = n < 2 ? 2 : n < 5 ? 5 : 10;
    return Math.round(step * mag);
  }

  function firstReach(model, metric, target) {
    for (const p of model.series) {
      if (p.t >= model.t0 && p[metric] >= target) return p.t;
    }
    return null;
  }

  function renderInsights() {
    const ul = $("#insights");
    const slots = activeSlots();
    const A = slots.includes("A") ? state.people.A?.model : null;
    const B = slots.includes("B") ? state.people.B?.model : null;
    const items = [];
    if (!A && !B) {
      ul.innerHTML = `<li class="muted">Load profiles to generate insights.</li>`;
      return;
    }

    const t0 = Model.fractionalYear();
    const tEnd = t0 + state.horizon;
    const yrWord = state.horizon === 1 ? "year" : "years";
    const name = (slot) => state.people[slot].profile.name || slot;

    if (A && B) {
      const cCross = findCrossing((t) => A.citationsAt(t), (t) => B.citationsAt(t), t0, tEnd);
      items.push(
        cCross
          ? `<b>${esc(name(cCross.winner))}</b> is projected to overtake in <b>total citations</b> around <b>${Math.round(cCross.t)}</b>.`
          : `No <b>total-citations</b> crossover within ${state.horizon} ${yrWord} — the gap ${
              A.citationsAt(tEnd) > B.citationsAt(tEnd) ? "widens for A" : "stays with B"
            }.`
      );
      const hCross = findCrossing((t) => A.hAt(t), (t) => B.hAt(t), t0, tEnd);
      items.push(
        hCross
          ? `<b>${esc(name(hCross.winner))}</b> is projected to overtake in <b>h-index</b> around <b>${Math.round(hCross.t)}</b>.`
          : `No <b>h-index</b> crossover within ${state.horizon} ${yrWord} (A: ${A.hAt(tEnd)}, B: ${B.hAt(tEnd)} by then).`
      );
      const dCit = A.citationsAt(tEnd) - B.citationsAt(tEnd);
      items.push(
        `By <b>${Math.round(tEnd)}</b>: A ≈ <b>${Model.fmtInt(A.citationsAt(tEnd))}</b> citations (h=${A.hAt(tEnd)}), ` +
          `B ≈ <b>${Model.fmtInt(B.citationsAt(tEnd))}</b> (h=${B.hAt(tEnd)}) — ` +
          `${dCit >= 0 ? "A ahead by" : "B ahead by"} <b>${Model.fmtInt(Math.abs(dCit))}</b>.`
      );
    }

    for (const slot of slots) {
      const m = state.people[slot]?.model;
      if (!m) continue;
      const who = esc(name(slot));
      const hNow = m.hNow;
      const hTarget = hNow > 0 ? hNow * 2 : 10;
      const tH = firstReach(m, "h", hTarget);
      const citTarget = nextMilestone(m.totalCitationsNow);
      const tC = firstReach(m, "citations", citTarget);
      const bits = [];
      bits.push(
        `${who}: current <b>${Model.fmtInt(m.totalCitationsNow)}</b> citations, h=<b>${hNow}</b> across ${m.nPapers} papers`
      );
      if (tH) bits.push(`h-index doubling to <b>${hTarget}</b> by <b>${Math.round(tH)}</b>`);
      if (tC) bits.push(`citations passing <b>${Model.fmtInt(citTarget)}</b> by <b>${Math.round(tC)}</b>`);
      items.push(bits.join(" · ") + ".");
    }

    items.push(
      `<span class="muted">Model assumes constant per-paper citation rates and career-average publication rates — treat as a straight-line baseline, not a forecast of breaks or decline.</span>`
    );
    ul.innerHTML = items.map((s) => `<li>${s}</li>`).join("");
  }

  /* ---------------- master render ---------------- */
  function renderAll() {
    rebuild();
    for (const slot of ["A", "B"]) renderCard(slot);
    renderCharts();
    renderTable();
    renderInsights();
  }

  /* ---------------- mode ---------------- */
  function setMode(mode) {
    state.mode = mode === "single" ? "single" : "compare";
    document.body.classList.toggle("mode-single", state.mode === "single");
    $$("#mode-toggle .seg").forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle("active", on);
      b.setAttribute("aria-checked", String(on));
    });
    $("#btn-demo").textContent = state.mode === "single" ? "Load demo" : "Load demo pair";
    // Entering single with only B populated: promote B to the visible slot.
    if (state.mode === "single" && !state.people.A && state.people.B) {
      state.people.A = state.people.B;
      state.people.B = null;
      field("A", "query").value = field("B", "query").value;
      setStatus("B", "", "");
    }
    renderAll();
  }

  /* ---------------- data loading ---------------- */
  function setProfile(slot, profile) {
    profile.source = profile.source || "manual";
    ensureMetrics(profile);
    state.people[slot] = { profile, model: null };
    const q = field(slot, "query");
    if (profile.user) q.value = `https://scholar.google.com/citations?user=${profile.user}`;
    renderAll();
  }

  /* Real Scholar pages sometimes lack the sidebar metrics table (or the input
     was a saved copy without it) — derive the headline stats from the paper
     list so the stats row never shows "–" for a profile that has papers. */
  function ensureMetrics(p) {
    const papers = Array.isArray(p.papers) ? p.papers : [];
    if (!papers.length) return;
    const m = p.metrics || (p.metrics = {});
    if (m.citations && m.citations.all != null) return; // official table present
    const cites = papers.map((x) => x.citations || 0);
    m.citations = { all: cites.reduce((s, c) => s + c, 0), since: null };
    m.h_index = { all: Model.computeH(cites), since: null };
    m.i10_index = { all: cites.filter((c) => c >= 10).length, since: null };
  }

  function clearSlot(slot) {
    state.people[slot] = null;
    field(slot, "query").value = "";
    field(slot, "pasteHtml").value = "";
    field(slot, "pasteList").value = "";
    setStatus(slot, "", "");
    field(slot, "alt").open = false;
    renderAll();
  }

  /* ----- server-mode fetch ----- */
  async function fetchFromServer(slot, q) {
    const res = await fetch(`api/profile?user=${encodeURIComponent(q)}`);
    const data = await res.json().catch(() => ({}));
    if (!data.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    if (data.warning) banner("warn", esc(data.warning));
    setProfile(slot, data);
    setStatus(slot, "ok", `Loaded ${data.papers.length} papers.`);
    field(slot, "alt").open = false;
  }

  /* ----- static-mode fetch: best-effort public mirrors ----- */
  function normalizeScholarUrl(q) {
    if (/^https?:\/\/scholar\.google\./i.test(q)) return q;
    if (/^[A-Za-z0-9_-]{4,64}$/.test(q)) {
      return `https://scholar.google.com/citations?user=${q}&hl=en`;
    }
    throw new Error("Couldn't read a Scholar profile URL or ID.");
  }

  function extractUserId(q) {
    const m = /[?&]user=([A-Za-z0-9_-]+)/.exec(q);
    return m ? m[1] : /^[A-Za-z0-9_-]{4,64}$/.test(q) ? q : null;
  }

  async function fetchViaProxies(url) {
    const attempts = [
      { u: `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`, unwrap: (t) => t },
      { u: `https://api.cors.lol/?url=${encodeURIComponent(url)}`, unwrap: (t) => t },
      {
        u: `https://whateverorigin.org/get?url=${encodeURIComponent(url)}`,
        unwrap: (t) => {
          try {
            const j = JSON.parse(t);
            return typeof j.contents === "string" ? j.contents : t;
          } catch { return t; }
        },
      },
    ];
    let lastErr = null;
    for (const a of attempts) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      try {
        const r = await fetch(a.u, { signal: ctrl.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const text = a.unwrap(await r.text());
        if (!/<html|<!doctype/i.test(text)) throw new Error("response is not HTML");
        if (/gsc_prf_in|gsc_a_tr|gsc_rsb/.test(text)) return text;
        throw new Error("page has no Scholar markers (likely blocked)");
      } catch (e) {
        lastErr = e;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(`All public mirrors failed${lastErr ? ` (${lastErr.message})` : ""}`);
  }

  async function fetchSlot(slot) {
    const q = field(slot, "query").value.trim();
    if (!q) {
      setStatus(slot, "error", "Enter a Scholar profile URL or user ID.");
      return;
    }
    const btn = field(slot, "fetch");
    btn.disabled = true;
    btn.textContent = "Fetching…";
    try {
      if (state.staticMode) {
        setStatus(slot, "", "Trying public mirrors…");
        const url = normalizeScholarUrl(q);
        const html = await fetchViaProxies(url);
        const profile = ScholarParse.parseProfile(html);
        if (!profile.name && !profile.papers.length) {
          throw new Error("Mirror returned a page that isn't a Scholar profile.");
        }
        profile.source = "google_scholar";
        profile.user = extractUserId(url);
        setProfile(slot, profile);
        setStatus(slot, "ok", `Loaded ${profile.papers.length} papers (via mirror).`);
        field(slot, "alt").open = false;
      } else {
        setStatus(slot, "", "Contacting Google Scholar…");
        await fetchFromServer(slot, q);
      }
    } catch (err) {
      const hint = state.staticMode
        ? `<span class="hint">Mirrors are unreliable for Scholar. Best: open your profile in a browser, <b>Save Page</b>, then <b>Load .html file</b> here — parsing runs entirely in your browser.</span>`
        : `<span class="hint">Scholar often blocks cloud servers. Use “Paste instead” below — or run locally (<code>python3 server.py</code>) for direct fetch.</span>`;
      setStatus(slot, "error", `${esc(err.message)}${hint}`);
      field(slot, "alt").open = true;
      if (!state.staticMode) {
        banner(
          "warn",
          `<b>Live Scholar fetch is blocked from this server.</b> Google Scholar restricts automated/datacenter traffic. You can still: <b>(1)</b> paste the profile page HTML, <b>(2)</b> paste a paper list, or <b>(3)</b> run the app on your own machine where direct fetch works.`
        );
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "Fetch";
    }
  }

  /* ----- paste / file (always parsed client-side) ----- */
  function applyParsedHtml(slot, html, sourceNote) {
    const profile = ScholarParse.parseProfile(html);
    if (!profile.name && !profile.papers.length) {
      setStatus(
        slot,
        "error",
        `That doesn't look like a Google Scholar profile page. ` +
          `Open your profile at <code>scholar.google.com/citations?user=…</code>, save the page, and load it here.`
      );
      return false;
    }
    profile.source = "pasted_html";
    setProfile(slot, profile);
    setStatus(
      slot,
      "ok",
      `Parsed ${profile.papers.length} papers from ${sourceNote}.`
    );
    return true;
  }

  function parseHtmlSlot(slot) {
    const html = field(slot, "pasteHtml").value.trim();
    if (!html) {
      setStatus(slot, "error", "Paste some profile HTML first.");
      return;
    }
    if (applyParsedHtml(slot, html, "pasted HTML")) field(slot, "alt").open = false;
  }

  function parseFileSlot(slot, file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (applyParsedHtml(slot, String(reader.result || ""), `“${file.name}”`)) {
        field(slot, "alt").open = false;
      }
    };
    reader.onerror = () => setStatus(slot, "error", "Could not read that file.");
    reader.readAsText(file);
  }

  function parseListSlot(slot) {
    const text = field(slot, "pasteList").value;
    const papers = [];
    const bad = [];
    text.split(/\r?\n/).forEach((line, i) => {
      const s = line.trim();
      if (!s) return;
      const parts = s.split(/\t|,|;|\s{2,}|\|/).map((x) => x.trim()).filter(Boolean);
      const toks = parts.length > 1 ? parts : s.split(/\s+/);
      let year = null, cites = null;
      const titleToks = [];
      for (const tk of toks) {
        if (year === null && /^(19|20)\d{2}$/.test(tk)) { year = +tk; continue; }
        if (cites === null && /^\d[\d,]*$/.test(tk)) { cites = +tk.replace(/,/g, ""); continue; }
        titleToks.push(tk);
      }
      if (year !== null && cites !== null && year >= 1950) {
        papers.push({ year, citations: cites, title: titleToks.join(" ") });
      } else {
        bad.push(i + 1);
      }
    });
    if (!papers.length) {
      setStatus(slot, "error", "No valid lines found. Use one paper per line: year, citations, title.");
      return;
    }
    const total = papers.reduce((s, p) => s + p.citations, 0);
    setProfile(slot, {
      name: `Manual entry (${papers.length} papers)`,
      affiliation: "Entered by hand",
      papers,
      metrics: {
        citations: { all: total, since: null },
        h_index: { all: Model.computeH(papers.map((p) => p.citations)), since: null },
        i10_index: { all: papers.filter((p) => p.citations >= 10).length, since: null },
      },
      source: "manual",
    });
    setStatus(
      slot,
      "ok",
      `Loaded ${papers.length} papers.` + (bad.length ? ` Skipped line(s): ${bad.join(", ")}.` : "")
    );
  }

  function loadDemo(slot) {
    const profile = slot === "A" ? Demo.personA() : Demo.personB();
    setProfile(slot, profile);
    setStatus(slot, "ok", "Fictional demo profile loaded.");
  }

  /* ---------------- wiring ---------------- */
  function wireSlot(slot) {
    field(slot, "fetch").addEventListener("click", () => fetchSlot(slot));
    field(slot, "query").addEventListener("keydown", (e) => {
      if (e.key === "Enter") fetchSlot(slot);
    });
    field(slot, "parseHtml").addEventListener("click", () => parseHtmlSlot(slot));
    field(slot, "fileHtml").addEventListener("change", (e) => {
      parseFileSlot(slot, e.target.files && e.target.files[0]);
      e.target.value = "";
    });
    field(slot, "parseList").addEventListener("click", () => parseListSlot(slot));
    field(slot, "demo").addEventListener("click", () => loadDemo(slot));
    field(slot, "remove").addEventListener("click", () => clearSlot(slot));
  }

  function loadDemoPair(silent) {
    if (state.mode === "single") {
      state.people.A = { profile: Demo.personA(), model: null };
      state.people.B = null;
      field("A", "query").value = "";
      field("B", "query").value = "";
      setStatus("A", "ok", "Fictional demo profile loaded.");
      setStatus("B", "", "");
    } else {
      state.people.A = { profile: Demo.personA(), model: null };
      state.people.B = { profile: Demo.personB(), model: null };
      field("A", "query").value = "";
      field("B", "query").value = "";
      setStatus("A", "ok", "Fictional demo profile loaded.");
      setStatus("B", "ok", "Fictional demo profile loaded.");
    }
    if (!silent) banner("info", state.mode === "single" ? DEMO_MSG.replace("pair", "profile").replace("two fictional researchers", "a fictional researcher") : DEMO_MSG);
    renderAll();
  }

  function clearAll() {
    state.people.A = null;
    state.people.B = null;
    for (const slot of ["A", "B"]) {
      field(slot, "query").value = "";
      field(slot, "pasteHtml").value = "";
      field(slot, "pasteList").value = "";
      setStatus(slot, "", "");
      field(slot, "alt").open = false;
    }
    banner(null);
    renderAll();
  }

  async function detectServer() {
    try {
      const r = await fetch("api/health", { cache: "no-store" });
      if (!r.ok) return false;
      const ct = r.headers.get("content-type") || "";
      if (!ct.includes("application/json")) return false;
      const j = await r.json();
      return !!j.ok;
    } catch {
      return false;
    }
  }

  /* ---------------- boot ---------------- */
  $("#rate-mode").addEventListener("change", (e) => {
    state.rateMode = e.target.value;
    renderAll();
  });
  $("#pub-override").addEventListener("input", (e) => {
    const v = e.target.value.trim();
    state.pubOverride = v === "" ? null : Math.max(0, Number(v));
    if (v !== "" && !Number.isFinite(state.pubOverride)) state.pubOverride = null;
    renderAll();
  });
  $$("#mode-toggle .seg").forEach((b) =>
    b.addEventListener("click", () => setMode(b.dataset.mode))
  );
  $("#btn-demo").addEventListener("click", () => loadDemoPair(false));
  $("#btn-clear").addEventListener("click", clearAll);

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderCharts, 150);
  });

  wireSlot("A");
  wireSlot("B");

  // Boot: demo immediately, then detect hosting and explain.
  loadDemoPair(true);
  detectServer().then((hasServer) => {
    state.staticMode = !hasServer;
    banner("info", hasServer ? DEMO_MSG : STATIC_MSG);
  });
})();
