/*
 * swcheck.js - OPS-11 (2026-11-04): the "my change didn't deploy" class. A PWA app's service worker keeps a hand-bumped cache name
 * ("trips-v7"); if public\ files changed and sw.js did not, phones can keep showing the old shell. Pure function: give it the change
 * list (as plan.js reads it) plus exists() / read(); it returns the apps to warn about. A WARNING in the plan, never a blocker.
 *
 * Exempt: an app with no public\sw.js file (the worker is generated dynamically by family-core\sw.js), and a sw.js stamped
 * "built-from:" (family-core's content-hash file: it is rebuilt, and checked by that app's own test, when public\ changes).
 */
function swWarnings(changes, { exists, read }) {
  const byFolder = new Map();
  for (const c of changes) {
    const m = /^([^/]+)\/public\/(.+)$/.exec(String(c.file).replace(/\\/g, "/"));
    if (!m) continue;
    const e = byFolder.get(m[1]) || { public: [], sw: false };
    if (m[2] === "sw.js") e.sw = true; else e.public.push(m[2]);
    byFolder.set(m[1], e);
  }
  const out = [];
  for (const [folder, e] of byFolder) {
    if (!e.public.length || e.sw) continue;
    const swPath = `${folder}/public/sw.js`;
    if (!exists(swPath)) continue;                                  // dynamic worker (family-core) or none
    if (/built-from:/.test(read(swPath) || "")) continue;            // content-hash worker
    out.push({ folder, files: e.public.slice(0, 5), more: Math.max(0, e.public.length - 5) });
  }
  return out;
}

function describe(w) {
  return `${w.folder}: public/ changed (${w.files.join(", ")}${w.more ? ` and ${w.more} more` : ""}) but public/sw.js did not; bump its cache name or phones may keep the old shell`;
}

module.exports = { swWarnings, describe };
