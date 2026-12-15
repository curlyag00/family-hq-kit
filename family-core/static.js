/*
 * static.js - how every app serves files: relative URLs, /_shared (the design system, read straight from disk) mounted FIRST, then
 * public\ only (never the app folder: it holds .env, the database and the source), dotfiles ignored, Cache-Control private,no-cache
 * (Cloudflare caches .js/.css for 4 hours otherwise). Mount before any catch-all route.
 *
 *   const { mount } = require("../family-core/static");
 *   mount(app, express, { root: path.join(__dirname, "..") });          // SHARED_DIR env overrides ..\shared (tests set it)
 *
 * Apps that serve a hand-picked list of files instead (the Dinner Duel leak of 2026-10-08 class) use allowlist().
 */
const path = require("path");

const noCache = { setHeaders: (res) => res.setHeader("Cache-Control", "private, no-cache") };

function mount(app, express, { root, publicDir, sharedDir } = {}) {
  const shared = sharedDir || process.env.SHARED_DIR || path.join(root, "..", "shared");
  const pub = publicDir || path.join(root, "public");
  app.use("/_shared", express.static(shared, noCache));
  app.use(express.static(pub, { index: "index.html", dotfiles: "ignore", ...noCache }));
  return { shared, pub };
}

// Middleware serving ONLY the named files (relative to dir), 404 for everything else, no traversal.
function allowlist(express, dir, files) {
  const ok = new Set(files);
  const stat = express.static(dir, { index: false, dotfiles: "ignore", ...noCache });
  return (req, res, next) => {
    const p = decodeURIComponent(req.path || "/");
    if (p.includes("..") || !ok.has(p.replace(/^\//, ""))) return next();
    return stat(req, res, next);
  };
}

module.exports = { mount, allowlist, noCache };
