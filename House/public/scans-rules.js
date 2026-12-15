/*
 * scans-rules.js - the house in 3D (2026-12-14). PURE, shared by the 3D page (window.ScanRules) and the server (require): the scan week,
 * which year a scan belongs to, the year slider, the 20 cm card's scale and the two-tap measure, what kind of file an upload is, and
 * the floor plan drawn from Smart Home's room rectangles.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ScanRules = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const CARD_M = 0.2;                 // the printed scale card: 20 cm between its two end marks
  const FORMATS = ["spz", "ply"];
  const MAX_PIN_LABEL = 60;

  // ---------------------------------------------------------------- the scan week: Christmas week, Dec 25-31
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const parse = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || "")); return m ? [+m[1], +m[2], +m[3]] : null; };
  const dayNum = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / 864e5);

  // -> { active, year, from, to, days_until }  (days_until 0 while it runs; the NEXT week once this year's is over)
  function scanWeek(today) {
    const p = parse(today);
    if (!p) throw new Error("today must be YYYY-MM-DD");
    const [y, m, d] = p;
    const active = m === 12 && d >= 25;
    const from = ymd(y, 12, 25), to = ymd(y, 12, 31);   // Dec 31 is the last day, so the next week is always this calendar year's
    return { active, year: y, from, to, days_until: active ? 0 : dayNum(y, 12, 25) - dayNum(y, m, d) };
  }

  // The year a scan counts for: the first week of January still belongs to last year's scan week (a late upload).
  function defaultYear(today) {
    const p = parse(today);
    if (!p) throw new Error("today must be YYYY-MM-DD");
    return p[1] === 1 && p[2] <= 7 ? p[0] - 1 : p[0];
  }

  // ---------------------------------------------------------------- the year slider
  // scans: [{ id, room, year, uploaded_at }] -> for one room, one entry per year (the newest upload that year wins), oldest first.
  function yearsFor(scans, room) {
    const n = (s) => String(s || "").trim().toLowerCase();
    const best = new Map();
    for (const s of scans || []) {
      if (n(s.room) !== n(room)) continue;
      const cur = best.get(s.year);
      if (!cur || String(s.uploaded_at) > String(cur.uploaded_at) || (s.uploaded_at === cur.uploaded_at && s.id > cur.id)) best.set(s.year, s);
    }
    return [...best.values()].sort((a, b) => a.year - b.year).map((s) => ({ year: s.year, scan_id: s.id }));
  }

  // ---------------------------------------------------------------- scale and measuring
  const isPoint = (p) => Array.isArray(p) && p.length === 3 && p.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e5);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  // The two taps on the card's end marks -> metres per scan unit. Taps on top of each other are refused (no scale from one point).
  function scaleFromCard(a, b, cardM = CARD_M) {
    if (!isPoint(a) || !isPoint(b)) throw new Error("tap both ends of the card");
    const d = dist(a, b);
    if (!(d > 1e-6)) throw new Error("the two taps are on the same spot: tap each end of the card");
    return cardM / d;
  }

  function formatLength(m) {
    const totalIn = m / 0.0254;
    let ft = Math.floor(totalIn / 12), inch = Math.round(totalIn - ft * 12);
    if (inch === 12) { ft += 1; inch = 0; }
    const imperial = ft > 0 ? `${ft} ft ${inch} in` : `${inch} in`;
    const metric = m < 1 ? `${Math.round(m * 100)} cm` : `${(Math.round(m * 100) / 100).toFixed(2)} m`;
    return `${imperial} (${metric})`;
  }

  // Two taps -> { m, text }. scale = metres per scan unit (null: the card hasn't been placed in this scan yet).
  function measure(a, b, scale) {
    if (!isPoint(a) || !isPoint(b)) throw new Error("tap two points");
    if (!(typeof scale === "number" && scale > 0)) throw new Error("place the scale card first");
    const m = dist(a, b) * scale;
    return { m, text: formatLength(m) };
  }

  // ---------------------------------------------------------------- uploads
  // The first bytes of an upload -> "ply" | "spz" | null. A PLY starts with "ply\n"; an SPZ is gzip (1f 8b) whose content starts with the
  // magic NGSP (0x5053474e, little-endian). `gunzipHead(buf)` returns the first bytes after gunzip (the server passes zlib; null = skip).
  function kindOf(head, gunzipHead) {
    if (!head || head.length < 4) return null;
    if (head[0] === 0x70 && head[1] === 0x6c && head[2] === 0x79 && (head[3] === 0x0a || head[3] === 0x0d)) return "ply";
    if (head[0] === 0x1f && head[1] === 0x8b) {
      if (!gunzipHead) return "spz";
      const g = gunzipHead(head);
      return g && g.length >= 4 && g[0] === 0x4e && g[1] === 0x47 && g[2] === 0x53 && g[3] === 0x50 ? "spz" : null;
    }
    return null;
  }

  function cleanLabel(v) {
    return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_PIN_LABEL);
  }

  // ---------------------------------------------------------------- the floor plan
  // rooms: [{ name, floor, x?, y?, w?, h?, outdoor }] (planrooms.list().rooms) -> [{ key, label, w, h, rooms: [...placed], unplaced: [...] }]
  // Each floor's box is the rooms' own bounds, so a plan drawn in one corner of the grid still fills the page.
  function planFloors(rooms) {
    const floors = [{ key: "down", label: "Downstairs" }, { key: "up", label: "Upstairs" }];
    return floors.map((f) => {
      const mine = (rooms || []).filter((r) => (r.floor === "up" ? "up" : "down") === f.key);
      const placed = mine.filter((r) => [r.x, r.y, r.w, r.h].every((v) => Number.isFinite(v)) && r.w > 0 && r.h > 0);
      if (!placed.length) return { ...f, w: 0, h: 0, rooms: [], unplaced: mine.map((r) => r.name) };
      const x0 = Math.min(...placed.map((r) => r.x)), y0 = Math.min(...placed.map((r) => r.y));
      const x1 = Math.max(...placed.map((r) => r.x + r.w)), y1 = Math.max(...placed.map((r) => r.y + r.h));
      return {
        ...f, w: x1 - x0, h: y1 - y0,
        rooms: placed.map((r) => ({ name: r.name, outdoor: !!r.outdoor, x: r.x - x0, y: r.y - y0, w: r.w, h: r.h })),
        unplaced: mine.filter((r) => !placed.includes(r)).map((r) => r.name),
      };
    }).filter((f) => f.rooms.length || f.unplaced.length);
  }

  return { CARD_M, FORMATS, scanWeek, defaultYear, yearsFor, isPoint, dist, scaleFromCard, formatLength, measure, kindOf, cleanLabel, planFloors };
});
