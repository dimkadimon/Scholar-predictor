"use strict";
/* Client-side Google Scholar profile HTML parser (port of server.py parse_profile).
   Lets the static GitHub Pages build parse pasted/saved profile HTML with no backend. */
(function (global) {
  function textOf(el) {
    if (!el) return "";
    const out = [];
    const walk = (n) => {
      if (n.nodeType === 3) {
        const t = n.textContent.trim();
        if (t) out.push(t);
      } else if (n.nodeType === 1) {
        for (const c of n.childNodes) walk(c);
      }
    };
    for (const c of el.childNodes) walk(c);
    return out.join(" ");
  }

  function toInt(s) {
    const digits = String(s || "").replace(/[^\d]/g, "");
    return digits ? parseInt(digits, 10) : 0;
  }

  function parseProfile(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");

    const nameEl = doc.querySelector("#gsc_prf_in");
    const name = nameEl ? textOf(nameEl) || null : null;

    let affiliation = null;
    const affEl = doc.querySelector("#gsc_prf_ivh");
    if (affEl) {
      affiliation = textOf(affEl)
        .replace(/^Verified email at\s*/i, "")
        .replace(/\s*[-–—]\s*Homepage\s*$/i, "")
        .replace(/^[\s\-–—|]+|[\s\-–—|]+$/g, "");
      if (!affiliation) affiliation = null;
    }

    const interests = [];
    for (const a of doc.querySelectorAll("a.gsc_prf_ila, .gsc_prf_il a")) {
      const t = textOf(a);
      if (t && !interests.includes(t)) interests.push(t);
    }

    // Metrics table: rows "Citations / h-index / i10-index / Views" × "All / Since YYYY"
    const metrics = {};
    for (const tr of doc.querySelectorAll("#gsc_rsb_st tr")) {
      const first = tr.querySelector("th, td");
      const tds = [...tr.querySelectorAll("td")];
      if (!first || first.tagName !== "TH" || tds.length === 0) continue;
      const label = textOf(first).toLowerCase();
      let key;
      if (label.includes("citation")) key = "citations";
      else if (label.startsWith("h") && label.includes("index")) key = "h_index";
      else if (label.includes("i10")) key = "i10_index";
      else if (label.includes("view")) key = "views";
      else key = label.replace(/\W+/g, "_").replace(/^_+|_+$/g, "");
      const vals = tds.map((td) => toInt(textOf(td)));
      if (key && vals.length) {
        metrics[key] = { all: vals[0], since: vals.length > 1 ? vals[1] : null };
      }
    }

    // Works table
    const papers = [];
    for (const row of doc.querySelectorAll(".gsc_a_tr")) {
      const tcell = row.querySelector(".gsc_a_t");
      if (!tcell) continue;
      const a = tcell.querySelector("a"); // title anchor comes first in the DOM
      let title = a ? textOf(a) : "";
      if (!title) title = textOf(tcell).slice(0, 300);
      const auth = row.querySelector(".gsc_a_t1");
      const venue = row.querySelector(".gsc_a_v");
      const yel = row.querySelector(".gsc_a_y");
      const year = yel ? toInt(textOf(yel)) : 0;
      let cites = 0;
      const cel = row.querySelector(".gsc_a_c");
      if (cel) {
        const link = cel.querySelector("a.gsc_a_ac") || cel.querySelector("a");
        if (link) cites = toInt(textOf(link));
      }
      papers.push({
        title,
        authors: auth ? textOf(auth) : "",
        venue: venue ? textOf(venue) : "",
        year,
        citations: cites,
      });
    }

    return { name, affiliation, interests, metrics, papers };
  }

  global.ScholarParse = { parseProfile };
})(typeof window !== "undefined" ? window : globalThis);
