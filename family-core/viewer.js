/*
 * viewer.js - the app's own check of WHO is asking, for apps the hub already limits (CR-3, code review 2026-12-07). The hub's gate is the
 * first lock; this is the second, so a request that reaches the app's port some other way (a link fetch, another local process, a hub bug)
 * is judged too. Used by Ride, Deals and Remodel (Alex only).
 *
 *   app.use(require("../../family-core/viewer").gate({ level: "private", machine: ["GET /api/status", "GET /api/summary", "/api/runner/"] }));
 *
 * - An Access email that is not at `level` ("private" = Alex, "adult" = Alex + Sam) -> 403, on every route behind the gate.
 * - NO email: only the `machine` routes pass (the hub's tile summary and the Tech page call those with no viewer; keep them to counts
 *   and dates, or give them their own token check like the runner routes). Everything else -> 403.
 *   A `machine` entry is "METHOD /exact/path", or a path prefix ending in "/" (any method; that route must check its own token).
 * Mount it AFTER /healthz, /_shared and the static files (they hold no data) and BEFORE every data route.
 */
const path = require("path");

const HEADER = "Cf-Access-Authenticated-User-Email";

function gate({ level = "private", machine = [], people, message = "This app is private." } = {}) {
  const PEOPLE = people || require(process.env.PEOPLE_MODULE || path.join(__dirname, "..", "access", "people"));
  const exact = new Set(machine.filter((m) => m.includes(" ")));
  const prefixes = machine.filter((m) => !m.includes(" "));
  const allowed = (p) => (level === "adult" ? !!(p && p.adult) : !!(p && p.private));
  return function viewerGate(req, res, next) {
    const email = String(req.get(HEADER) || "").trim().toLowerCase();
    if (email) {
      if (allowed(PEOPLE.find(email))) return next();
    } else if (exact.has(`${req.method} ${req.path}`) || prefixes.some((p) => req.path.startsWith(p))) {
      return next();
    }
    res.status(403);
    return req.path.startsWith("/api/") ? res.json({ error: message }) : res.type("text/plain").send(message);
  };
}

module.exports = { gate, HEADER };
