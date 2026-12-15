// lifecycle.js - HS2-10 (2026-11-13): every thing as a bar from the year it was bought to the year it is expected to need replacing, with the warranty end and today marked.
// Pure (UMD): `rows(items, replacements, todayIso)` -> { from, to, now, rows: [{ id, name, start, end, warranty, overdue, estimated }], missing: [names] }. Years only.
// Items with no purchase year are listed under `missing` (nothing is guessed). `replacements` is GET api/replacements `things` (life_years / replace_year per thing).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.HouseLifecycle = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const yearOf = (iso) => (/^\d{4}/.test(String(iso || "")) ? Number(String(iso).slice(0, 4)) : null);

  function rows(items, things, todayIso) {
    const now = yearOf(todayIso);
    const byId = new Map((things || []).map((t) => [t.id, t]));
    const out = [], missing = [];
    for (const i of items || []) {
      if (i.retired_on) continue;
      const start = yearOf(i.purchased_on);
      const t = byId.get(i.id) || {};
      if (start == null) { missing.push(i.name); continue; }
      const end = t.replace_year != null ? t.replace_year : t.life_years ? start + t.life_years : null;
      out.push({ id: i.id, name: i.name, start, end, warranty: yearOf(i.warranty_until), overdue: end != null && end < now, estimated: t.life_source !== "own" });
    }
    out.sort((a, b) => (a.end == null) - (b.end == null) || (a.end || 0) - (b.end || 0) || a.name.localeCompare(b.name));
    const years = out.flatMap((r) => [r.start, r.end, r.warranty, now]).filter((y) => y != null);
    return { from: years.length ? Math.min(...years) : now, to: years.length ? Math.max(...years, now + 1) : now + 1, now, rows: out, missing };
  }

  // Inline SVG-free layout: percentages for a CSS bar chart. -> { left, width, warranty, now } in 0-100
  function layout(model, r) {
    const span = Math.max(1, model.to - model.from);
    const pc = (y) => Math.max(0, Math.min(100, ((y - model.from) / span) * 100));
    const end = r.end != null ? r.end : model.now;
    return { left: pc(r.start), width: Math.max(1.5, pc(end) - pc(r.start)), warranty: r.warranty != null ? pc(r.warranty) : null, now: pc(model.now) };
  }

  return { rows, layout, yearOf };
});
