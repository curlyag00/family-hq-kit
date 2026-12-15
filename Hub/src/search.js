/*
 * search.js - the hub's search box (2026-10-24). One question, asked of every app the viewer may see.
 *
 * An app opts in with `search: true` in apps.js and answers GET /api/search?q=...  ->  { results: [{ kind, title, detail?, link, external? }] }.
 * The hub only asks apps the viewer can see (the same canSee as the proxy and the tiles), forwards the viewer's Access email, gives each app 2.5 s, and
 * treats whatever comes back as untrusted: text is cleaned, a link must be a plain path or hash inside the app (or an https link when the app says
 * `external`), at most 8 hits per app. An app that does not answer is listed, never fatal. The hub also matches app names and blurbs itself.
 * I3 (2026-12-11): a hit may carry `when: "YYYY-MM-DD"` (the item's own date); among hits that match equally well, the newer one comes first
 * and undated ones after them (an app that sends no dates keeps its own order).
 * A hash link may carry "=" and "&" (Tracks opens a workout with "#w=12").
 */
const viewerSign = require("./viewersign");   // CR-8: signed viewer
const TEXT = /[\u0000-\u001f\u007f<>]/g;
const clean = (v, n) => String(v ?? "").replace(TEXT, " ").replace(/\s+/g, " ").trim().slice(0, n);
// A path inside the app: "", "#things", "#trip/4", "api/x", "/people/3" - never a scheme, never "//host".
const REL = /^(?:#[A-Za-z0-9_\-/.%=&]*|(?!\/\/)\/?[A-Za-z0-9_\-/.%]*(?:[?#][A-Za-z0-9_\-/.%=&]*)?)$/;
const MAX_PER_APP = 8;
const TIMEOUT_MS = 2500;

function cleanQuery(q) {
  const s = clean(q, 60);
  return s.length >= 2 ? s : null;
}

function cleanHit(h, key, external, hubPath) {
  if (!h || typeof h !== "object") return null;
  const title = clean(h.title, 120);
  if (!title) return null;
  let link;
  const raw = String(h.link ?? "");
  if (h.external === true && external !== false && /^https:\/\/[^\s"'<>]+$/.test(raw) && raw.length <= 400) link = raw;
  else if (REL.test(raw) && raw.length <= 200) link = hubPath(key, raw);
  else return null;
  const out = { kind: clean(h.kind, 30), title, detail: clean(h.detail, 140), link, external: link.startsWith("https://") };
  if (typeof h.when === "string" && /^\d{4}-\d{2}-\d{2}$/.test(h.when)) out.when = h.when;
  return out;
}

// HB2-5: how well a hit's title matches the query: 3 exact, 2 starts with it, 1 has it as a whole word, 0 anything else.
function score(title, lc) {
  const t = String(title).toLowerCase();
  if (t === lc) return 3;
  if (t.startsWith(lc)) return 2;
  for (let i = t.indexOf(lc); i > 0; i = t.indexOf(lc, i + 1)) if (!/[a-z0-9]/.test(t[i - 1])) return 1;
  return 0;
}
// Best matches first inside a group, then (I3) the newer dated item, then the app's own order; the group holding the best match first (the Apps group wins a tie).
// HB-2: `recents` (app keys, most opened first) breaks a tie between groups: the app this person opens most comes first.
const newer = (a, b) => { a = a || ""; b = b || ""; return a < b ? 1 : a > b ? -1 : 0; };   // newer date first; an undated hit after the dated ones
function rank(groups, lc, recents) {
  const rec = (k) => { const i = (recents || []).indexOf(k); return i < 0 ? 1e9 : i; };
  for (const g of groups) { g.results = g.results.map((r, i) => ({ r, i, s: score(r.title, lc) })).sort((x, y) => y.s - x.s || newer(x.r.when, y.r.when) || x.i - y.i).map((x) => ({ ...x.r })); g.best = g.results.length ? score(g.results[0].title, lc) : 0; }
  const order = groups.map((g, i) => ({ g, i })).sort((x, y) => y.g.best - x.g.best || rec(x.g.key) - rec(y.g.key) || x.i - y.i).map((x) => x.g);
  for (const g of order) delete g.best;
  return order;
}

// deps: { apps, canSee, hubPath, fetchImpl }. -> { q, groups: [{ key, name, results }], errors: [{ app, name, error }] }
async function search(qRaw, viewer, email, deps) {
  const q = cleanQuery(qRaw);
  if (!q) return { q: "", groups: [], errors: [] };
  const { apps, canSee, hubPath } = deps;
  const fetchImpl = deps.fetchImpl || ((...a) => fetch(...a));
  const visible = apps.filter((a) => !a.basePath && canSee(a, viewer));
  const errors = [];
  const groups = [];

  const lc = q.toLowerCase();
  const named = visible.filter((a) => `${a.name} ${a.blurb || ""}`.toLowerCase().includes(lc)).slice(0, MAX_PER_APP);
  if (named.length) groups.push({ key: "hub", name: "Apps", results: named.map((a) => ({ kind: "App", title: a.name, detail: clean(a.blurb, 140), link: `/${a.key}/`, external: false })) });

  const asked = visible.filter((a) => a.search);
  const answers = await Promise.all(asked.map(async (a) => {
    try {
      const r = await fetchImpl(`${a.target}/api/search?q=${encodeURIComponent(q)}`, { headers: viewerSign.headers(email), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      const results = (Array.isArray(j && j.results) ? j.results : []).map((h) => cleanHit(h, a.key, true, hubPath)).filter(Boolean).slice(0, MAX_PER_APP);
      return { a, results };
    } catch (e) {
      errors.push({ app: a.key, name: a.name, error: e.name === "TimeoutError" ? "timeout" : e.message });
      return { a, results: [] };
    }
  }));
  for (const { a, results } of answers) if (results.length) groups.push({ key: a.key, name: a.name, results });
  return { q, groups: rank(groups, lc, deps.recents), errors };
}

module.exports = { score, rank, search, cleanQuery, cleanHit, REL };
