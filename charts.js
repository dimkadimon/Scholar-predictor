"use strict";
/* Dependency-free SVG line charts: axes, grid, now-line, dashed projection, hover tooltip. */
const Charts = (() => {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  function yTicks(maxVal, n = 5) {
    if (!(maxVal > 0)) return [0, 1];
    const raw = maxVal / n;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    const ticks = [];
    for (let v = 0; v <= maxVal + step * 0.5; v += step) ticks.push(+v.toFixed(10));
    if (ticks[ticks.length - 1] < maxVal) ticks.push(ticks[ticks.length - 1] + step);
    return ticks;
  }

  function xTicks(x0, x1, maxLab = 9) {
    const span = Math.max(x1 - x0, 0.5);
    const cands = [1, 2, 5, 10, 20, 25, 50];
    let step = cands[cands.length - 1];
    for (const c of cands) {
      if (span / c <= maxLab) { step = c; break; }
    }
    const out = [];
    for (let y = Math.ceil(x0 / step) * step; y <= x1; y += step) out.push(y);
    return out;
  }

  function fmtT(t) {
    let y = Math.floor(t);
    let m = Math.round((t - y) * 12);
    if (m >= 12) { m = 0; y++; }
    m = Math.min(11, Math.max(0, m));
    return `${MONTHS[m]} ${y}`;
  }

  function nearestIdx(points, t) {
    let lo = 0, hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(points[lo - 1].t - t) < Math.abs(points[lo].t - t)) return lo - 1;
    return lo;
  }

  function pathOf(points, metric, X, Y, pred) {
    let d = "";
    let started = false;
    for (const p of points) {
      if (!pred(p.t)) continue;
      d += (started ? "L" : "M") + X(p.t).toFixed(1) + " " + Y(p[metric]).toFixed(1) + " ";
      started = true;
    }
    return d.trim();
  }

  function render(container, spec) {
    container._spec = spec;
    const series = (spec.series || []).filter((s) => s.points && s.points.length > 1);
    if (!series.length) {
      container.innerHTML = '<div class="chart-empty">Load one or two profiles to see the projection.</div>';
      return;
    }

    const w = Math.max(container.clientWidth || 0, 300);
    const h = spec.height || 360;
    const M = { top: 20, r: 20, b: 42, l: 64 };
    const iw = w - M.l - M.r;
    const ih = h - M.top - M.b;
    const metric = spec.metric || "citations";
    const nowT = spec.nowT;

    let x0 = Infinity, x1 = -Infinity, vMax = 0;
    for (const s of series) {
      x0 = Math.min(x0, s.points[0].t);
      x1 = Math.max(x1, s.points[s.points.length - 1].t);
      for (const p of s.points) vMax = Math.max(vMax, p[metric] || 0);
    }
    const xPad = Math.max(0.4, (x1 - x0) * 0.015);
    x0 -= xPad;
    x1 += xPad;

    const ticksY = yTicks(vMax);
    const yTop = ticksY[ticksY.length - 1];
    // ~44px per year label so mobile widths don't run labels together
    const ticksX = xTicks(x0, x1, Math.max(3, Math.floor(iw / 44)));

    const X = (t) => M.l + ((t - x0) / (x1 - x0)) * iw;
    const Y = (v) => M.top + ih - (v / yTop) * ih;
    const yFmt = spec.yFmt || Model.fmtCompact;
    const nowX = X(nowT);

    let svg = `<svg class="chart-svg" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img">`;
    // future shading
    svg += `<rect x="${nowX.toFixed(1)}" y="${M.top}" width="${Math.max(0, w - M.r - nowX).toFixed(1)}" height="${ih}" fill="#f8fafc"/>`;
    // horizontal grid + y labels
    for (const v of ticksY) {
      const y = Y(v).toFixed(1);
      svg += `<line x1="${M.l}" y1="${y}" x2="${w - M.r}" y2="${y}" stroke="#eef2f7" stroke-width="1"/>`;
      svg += `<text x="${M.l - 9}" y="${y}" class="ax-lab" text-anchor="end" dominant-baseline="middle">${esc(yFmt(v))}</text>`;
    }
    // x labels
    for (const yr of ticksX) {
      const x = X(yr);
      if (x < M.l - 2 || x > w - M.r + 2) continue;
      svg += `<text x="${x.toFixed(1)}" y="${h - M.b + 20}" class="ax-lab" text-anchor="middle">${yr}</text>`;
    }
    // axes
    svg += `<line x1="${M.l}" y1="${M.top + ih}" x2="${w - M.r}" y2="${M.top + ih}" stroke="#cbd5e1"/>`;
    svg += `<line x1="${M.l}" y1="${M.top}" x2="${M.l}" y2="${M.top + ih}" stroke="#cbd5e1"/>`;
    // now line
    svg += `<line x1="${nowX.toFixed(1)}" y1="${M.top}" x2="${nowX.toFixed(1)}" y2="${M.top + ih}" stroke="#94a3b8" stroke-width="1.25" stroke-dasharray="3 3"/>`;
    svg += `<text x="${(nowX + 6).toFixed(1)}" y="${M.top + 12}" class="now-lab">now</text>`;
    // series: past solid, future dashed
    for (const s of series) {
      const past = pathOf(s.points, metric, X, Y, (t) => t <= nowT + 1e-9);
      const fut = pathOf(s.points, metric, X, Y, (t) => t >= nowT - 1e-9);
      if (past) svg += `<path d="${past}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`;
      if (fut) svg += `<path d="${fut}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-dasharray="7 5" stroke-linejoin="round" stroke-linecap="round" opacity="0.9"/>`;
      // current-value dot
      const i = nearestIdx(s.points, nowT);
      const p = s.points[i];
      svg += `<circle cx="${X(p.t).toFixed(1)}" cy="${Y(p[metric]).toFixed(1)}" r="4.2" fill="${s.color}" stroke="#fff" stroke-width="2"/>`;
    }
    // hover layer
    svg += `<line class="hover-line" x1="0" y1="${M.top}" x2="0" y2="${M.top + ih}" stroke="#475569" stroke-width="1" visibility="hidden"/>`;
    for (let i = 0; i < series.length; i++) {
      svg += `<circle class="hover-dot" data-i="${i}" r="4.5" fill="${series[i].color}" stroke="#fff" stroke-width="2" visibility="hidden"/>`;
    }
    svg += `</svg><div class="chart-tip" visibility="hidden"></div>`;

    container.innerHTML = svg;

    const svgEl = container.querySelector("svg");
    const line = container.querySelector(".hover-line");
    const dots = [...container.querySelectorAll(".hover-dot")];
    const tip = container.querySelector(".chart-tip");

    function hide() {
      line.setAttribute("visibility", "hidden");
      dots.forEach((d) => d.setAttribute("visibility", "hidden"));
      tip.style.display = "none";
    }

    svgEl.addEventListener("pointermove", (e) => {
      const rect = svgEl.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * w;
      if (px < M.l || px > w - M.r) { hide(); return; }
      const t = x0 + ((px - M.l) / iw) * (x1 - x0);
      line.setAttribute("x1", px.toFixed(1));
      line.setAttribute("x2", px.toFixed(1));
      line.setAttribute("visibility", "visible");

      let rows = "";
      series.forEach((s, i) => {
        const p = s.points[nearestIdx(s.points, t)];
        const cx = X(p.t), cy = Y(p[metric]);
        dots[i].setAttribute("cx", cx.toFixed(1));
        dots[i].setAttribute("cy", cy.toFixed(1));
        dots[i].setAttribute("visibility", "visible");
        const val = metric === "h" ? String(Math.round(p[metric])) : Model.fmtInt(p[metric]);
        rows += `<div class="tt-row"><span class="tt-dot" style="background:${s.color}"></span><span class="tt-name">${esc(s.name)}</span><span class="tt-val">${val}</span></div>`;
      });
      tip.innerHTML = `<div class="tt-head">${fmtT(t)}</div>${rows}`;
      tip.style.display = "block";
      const cRect = container.getBoundingClientRect();
      let left = e.clientX - cRect.left + 14;
      if (left + tip.offsetWidth > cRect.width - 6) left = e.clientX - cRect.left - tip.offsetWidth - 14;
      tip.style.left = Math.max(4, left) + "px";
      tip.style.top = Math.max(4, e.clientY - cRect.top - tip.offsetHeight - 10) + "px";
    });
    svgEl.addEventListener("pointerleave", hide);
  }

  return { render, fmtT, esc };
})();
