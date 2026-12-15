// charts.js - the shared SVG chart helper (INT-6, 2026-11-05). Served to every app as _shared/charts.js; loaded by the page (global `familyCharts`)
// and by the tests (require). PURE: numbers in, SVG strings out, no DOM, no clock, no random, so the same input always gives the same markup.
//
//   familyCharts.sparkline(values, { target, label, w, h, pad, minPoints, cls })            tiny trend line, "" when too few points
//   familyCharts.bandChart(points, { bands, marks, yMin, yMax, label, empty, color, w, h }) line over shaded bands (OK / bad ranges) + marker lines
//   familyCharts.timeline(markers, [from, to], { now, label, w, h })                         markers on a time axis
//   familyCharts.lineWithProjection(history, { mid, low, high, size, freed }, { label, ... }) history + dashed projection + low/high band
//
// Colours are design tokens or currentColor only (shared/tokens.css); nothing here hard-codes a colour. Every svg has role="img" and an aria-label
// (the caller passes the words; this file never invents a claim). All text from outside goes through esc(). Sizes come from the viewBox.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.familyCharts = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
  const num = (v) => (v == null || v === "" ? NaN : Number(v));
  const finite = (v) => Number.isFinite(num(v));
  const TONE = { good: "var(--good-bg)", bad: "var(--bad-bg)", warn: "var(--warn-bg)" };

  // linear scale: domain [a, b] -> range [c, d]; a flat domain maps to the middle of the range
  function scale(a, b, c, d) {
    const span = b - a;
    return (v) => (span === 0 ? (c + d) / 2 : c + ((v - a) / span) * (d - c));
  }

  // ---------------------------------------------------------------- sparkline
  // values: numbers, oldest first. opts.target draws a dashed reference line and is included in the range. Hidden ("") under minPoints (default 3).
  function sparkline(values, o) {
    o = o || {};
    const ys = (Array.isArray(values) ? values : []).map(num).filter(Number.isFinite);
    const min = o.minPoints == null ? 3 : o.minPoints;
    if (ys.length < Math.max(2, min)) return "";
    const W = o.w || 140, H = o.h || 30, P = o.pad == null ? 3 : o.pad, cls = o.cls == null ? "spark" : o.cls;
    const target = finite(o.target) ? num(o.target) : null;
    const lo = Math.min(...ys, target == null ? Infinity : target), hi = Math.max(...ys, target == null ? -Infinity : target);
    const X = scale(0, ys.length - 1, P, W - P), Y = scale(lo, hi, H - P, P);
    const line = ys.map((v, i) => `${n1(X(i))},${n1(Y(v))}`).join(" ");
    const label = o.label != null ? o.label : `Trend over ${ys.length} points, from ${ys[0]} to ${ys[ys.length - 1]}`;
    const tl = target == null ? "" : `<line x1="${P}" x2="${W - P}" y1="${n1(Y(target))}" y2="${n1(Y(target))}" stroke="currentColor" stroke-opacity=".45" stroke-dasharray="3 3"/>`;
    return `<svg class="${esc(cls)}" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">${tl}`
      + `<polyline points="${line}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>`
      + `<circle cx="${n1(X(ys.length - 1))}" cy="${n1(Y(ys[ys.length - 1]))}" r="2.4" fill="currentColor"/></svg>`;
  }

  // ---------------------------------------------------------------- bandChart
  // points: [[x, y], ...] oldest first. bands: [{ from, to, tone }] where from/to may be null for "to the edge" (tone good|bad|warn).
  // marks: [x, ...] dashed vertical lines (only those inside the plotted x range). yMin/yMax widen the y range. color(y) -> css colour for a dot.
  function bandChart(points, o) {
    o = o || {};
    const W = o.w || 300, H = o.h || 90, P = o.pad == null ? 6 : o.pad;
    const pts = (Array.isArray(points) ? points : []).filter((p) => p && finite(p[0]) && finite(p[1])).map((p) => [num(p[0]), num(p[1])]);
    const label = o.label != null ? o.label : "Chart";
    if (pts.length < 2) {
      return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.empty || "Not enough data yet")}"><text x="${W / 2}" y="${H / 2 + 5}" text-anchor="middle" fill="currentColor" opacity=".4" font-size="12">${esc(o.empty || "Not enough data yet")}</text></svg>`;
    }
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const y0 = Math.min(finite(o.yMin) ? num(o.yMin) : Infinity, ...ys), y1 = Math.max(finite(o.yMax) ? num(o.yMax) : -Infinity, ...ys);
    const X = scale(x0, x1, P, W - P), Y = scale(y0, y1, H - P, P);
    const bands = (o.bands || []).map((b) => {
      const hi = b.to == null ? null : (b.from == null ? num(b.to) : Math.max(num(b.from), num(b.to)));
      const lo = b.from == null ? null : (b.to == null ? num(b.from) : Math.min(num(b.from), num(b.to)));
      const yt = hi == null ? 0 : Math.max(0, Y(hi)), yb = lo == null ? H : Math.min(H, Y(lo));   // null = out to the edge of the chart
      return `<rect x="0" y="${n1(yt)}" width="${W}" height="${n1(Math.max(0, yb - yt))}" style="fill:${TONE[b.tone] || TONE.good}"/>`;
    }).join("");
    const flags = (o.marks || []).filter((m) => finite(m) && num(m) >= x0 && num(m) <= x1).map((m) => `<line x1="${n1(X(num(m)))}" x2="${n1(X(num(m)))}" y1="0" y2="${H}" stroke="currentColor" stroke-width="1.5" stroke-dasharray="3 3" opacity=".55" vector-effect="non-scaling-stroke"/>`).join("");
    const d = pts.map((p, i) => `${i ? "L" : "M"}${n1(X(p[0]))},${n1(Y(p[1]))}`).join("");
    const dots = pts.map((p) => `<circle cx="${n1(X(p[0]))}" cy="${n1(Y(p[1]))}" r="2.5" fill="${esc((typeof o.color === "function" && o.color(p[1])) || "var(--accent)")}"/>`).join("");
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">${bands}${flags}`
      + `<path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/>${dots}</svg>`;
  }

  // ---------------------------------------------------------------- timeline
  // markers: [{ at, label, tone }] (at = number on the same axis as range), range: [from, to]. opts.now draws a "today" tick.
  function timeline(markers, range, o) {
    o = o || {};
    const W = o.w || 320, H = o.h || 44, L = 8, R = 8, mid = Math.round(H / 2);
    const a = num(range && range[0]), b = num(range && range[1]);
    const label = o.label != null ? o.label : "Timeline";
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"></svg>`;
    const X = scale(a, b, L, W - R);
    const ms = (Array.isArray(markers) ? markers : []).filter((m) => m && finite(m.at) && num(m.at) >= a && num(m.at) <= b).sort((p, q) => num(p.at) - num(q.at));
    const toneVar = { good: "var(--good)", bad: "var(--bad)", warn: "var(--warn)" };
    const dots = ms.map((m) => `<circle cx="${n1(X(num(m.at)))}" cy="${mid}" r="4" fill="${toneVar[m.tone] || "var(--accent)"}"><title>${esc(m.label || "")}</title></circle>`).join("");
    const now = finite(o.now) && num(o.now) >= a && num(o.now) <= b ? `<line x1="${n1(X(num(o.now)))}" x2="${n1(X(num(o.now)))}" y1="4" y2="${H - 4}" stroke="currentColor" stroke-width="1.5" stroke-dasharray="3 3"/>` : "";
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">`
      + `<line x1="${L}" x2="${W - R}" y1="${mid}" y2="${mid}" stroke="var(--line)" stroke-width="2"/>${now}${dots}</svg>`;
  }

  // ---------------------------------------------------------------- lineWithProjection
  // history: [{ x, y }] oldest first. proj: { mid: [{x,y}], low: [{x,y}], high: [{x,y}], size (a "full" reference line), freed: { x, from, to } }.
  // opts: { w, h, label, yTick(v) -> text, xLabel(x) -> text, xMax, ticks } ; classes hist / proj / band / cap / free / freedot / grid match Media's CSS.
  function lineWithProjection(history, proj, o) {
    o = o || {};
    proj = proj || {};
    const W = o.w || 320, H = o.h || 150, L = o.l == null ? 36 : o.l, R = o.r == null ? 8 : o.r, T = o.t == null ? 8 : o.t, B = o.b == null ? 20 : o.b;
    const hist = (Array.isArray(history) ? history : []).filter((p) => p && finite(p.x) && finite(p.y)).map((p) => ({ x: num(p.x), y: num(p.y) }));
    const clean = (arr) => (Array.isArray(arr) ? arr : []).filter((p) => p && finite(p.x) && finite(p.y)).map((p) => ({ x: num(p.x), y: num(p.y) }));
    const mid = clean(proj.mid), low = clean(proj.low), high = clean(proj.high);
    const label = o.label != null ? o.label : "Chart";
    if (hist.length < 2) return "";
    const allx = hist.map((p) => p.x).concat(mid.map((p) => p.x), finite(o.xMax) ? [num(o.xMax)] : []);
    const x0 = Math.min(...allx), x1 = Math.max(...allx);
    const ally = hist.map((p) => p.y).concat(mid.map((p) => p.y), low.map((p) => p.y), high.map((p) => p.y), finite(proj.size) ? [num(proj.size)] : [],
      proj.freed && finite(proj.freed.to) ? [num(proj.freed.to)] : []);
    let y0 = Math.min(...ally), y1 = Math.max(...ally);
    const pad = Math.max((y1 - y0) * 0.06, finite(o.minPad) ? num(o.minPad) : 1e-9); y0 -= pad; y1 += pad;
    const X = scale(x0, x1, L, W - R), Y = scale(y0, y1, H - B, T);
    const pts = (arr) => arr.map((p) => `${n1(X(p.x))},${n1(Y(p.y))}`).join(" ");
    let g = "";
    const ticks = o.ticks == null ? 3 : o.ticks;
    for (let i = 0; i <= ticks; i++) {
      const v = y0 + ((y1 - y0) * i) / ticks, y = n1(Y(v));
      g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" stroke="var(--line)" stroke-width="1"/>`
        + (typeof o.yTick === "function" ? `<text x="${L - 4}" y="${n1(Y(v) + 3)}" text-anchor="end" fill="currentColor" font-size="10">${esc(o.yTick(v))}</text>` : "");
    }
    if (typeof o.xLabel === "function") {
      g += `<text x="${L}" y="${H - 5}" fill="currentColor" font-size="10">${esc(o.xLabel(x0))}</text><text x="${W - R}" y="${H - 5}" text-anchor="end" fill="currentColor" font-size="10">${esc(o.xLabel(x1))}</text>`;
    }
    if (finite(proj.size)) {
      const ys = n1(Y(num(proj.size)));
      g += `<line class="cap" x1="${L}" x2="${W - R}" y1="${ys}" y2="${ys}" stroke="currentColor" stroke-width="1" stroke-dasharray="2 3" opacity=".6"/>`
        + (o.sizeLabel ? `<text x="${W - R}" y="${n1(Y(num(proj.size)) - 3)}" text-anchor="end" fill="currentColor" font-size="10">${esc(o.sizeLabel)}</text>` : "");
    }
    if (mid.length) {
      if (low.length && high.length) g += `<polygon class="band" points="${pts(low)} ${pts(high.slice().reverse())}" style="fill:var(--accent);fill-opacity:.15"/>`;
      g += `<polyline class="proj" points="${pts(mid)}" fill="none" stroke="var(--accent)" stroke-width="1.6" stroke-dasharray="5 4"/>`;
    }
    g += `<polyline class="hist" points="${pts(hist)}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (proj.freed && finite(proj.freed.x) && finite(proj.freed.from) && finite(proj.freed.to)) {
      const fx = n1(X(num(proj.freed.x)));
      g += `<line class="free" x1="${fx}" x2="${fx}" y1="${n1(Y(num(proj.freed.from)))}" y2="${n1(Y(num(proj.freed.to)))}" stroke="var(--good)" stroke-width="2"/>`
        + `<circle class="freedot" cx="${fx}" cy="${n1(Y(num(proj.freed.to)))}" r="3" fill="var(--good)"/>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${g}</svg>`;
  }

  return { esc, scale, sparkline, bandChart, timeline, lineWithProjection };
});
