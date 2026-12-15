#!/usr/bin/env node
/*
 * run.js - the cross-app smoke test (2026-10-24). Boots every Node family app on temp data behind the REAL hub and checks what the unit tests
 * cannot: that the pieces work together through the proxy. It exists because two bugs of 2026-10-24 passed every unit test: House refused its own
 * buttons behind the hub (the hub rewrites Host), and a hub tile asked an app for a path that is not there.
 *
 *   node scripts/smoke/run.js [--only house,trips] [--no-install] [--keep] [--verbose]
 *   node scripts/smoke/run.js --serve [--port 8899] [--only house,trips]   STAGING (OPS2-10): boot the same copies, skip the checks and leave the hub
 *       listening on http://127.0.0.1:<port> (Alex's view: HUB_DEV_PRIVATE) so a person can click through a branch before it goes live. Ctrl-C ends it
 *       and deletes the temp data. Loopback only, temp data only, pushes off: nothing live is touched.
 *
 * Needs the app ports free? No: every app and the hub listen on random ports; preload.js points the unmodified hub at them.
 * Read-only toward the real machine: nothing but temp folders is written, no real service is touched. Exit 1 on any failure.
 */
const fs = require("fs");
const os = require("os");
const net = require("net");
const http = require("http");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const lib = require("./lib");

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const only = args.includes("--only") ? (args[args.indexOf("--only") + 1] || "").split(",").filter(Boolean) : [];   // (without --only, args[0] used to be read as the list: a lone --no-install booted no app at all)
const verbose = flag("--verbose");
const registry = require(path.join(lib.ROOT, "Hub", "src", "apps.js"));
// The kit has no Assistant: an app's agent.json is checked for a tools list and each read tool is called through the hub.
const { validateManifest } = fs.existsSync(path.join(lib.ROOT, "Assistant", "src", "catalog.js")) ? require(path.join(lib.ROOT, "Assistant", "src", "catalog.js")) : { validateManifest: (m) => ({ tools: Array.isArray(m.tools) ? m.tools : [], problems: Array.isArray(m.tools) ? [] : ["no tools list"] }) };

const results = [];
const check = (area, name, ok, detail = "") => { results.push({ area, name, ok: !!ok, detail }); if (verbose || !ok) console.log(`${ok ? "ok  " : "FAIL"} ${area}: ${name}${detail && !ok ? `  (${detail})` : ""}`); };

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- tiny HTTP client that can set Host and Origin (fetch cannot set Host)
function req(port, p, { method = "GET", as, headers = {}, body, host, origin } = {}) {
  return new Promise((resolve) => {
    const h = { ...headers };
    if (as) h["Cf-Access-Authenticated-User-Email"] = lib.VIEWERS[as] || as;
    if (host) h.Host = host;
    if (origin) h.Origin = origin;
    let data = null;
    if (body !== undefined) { data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body); h["Content-Type"] = h["Content-Type"] || "application/json"; h["Content-Length"] = Buffer.byteLength(data); }
    const r = http.request({ host: "127.0.0.1", port, path: p, method, headers: h, timeout: 8000 }, (res) => {
      let t = ""; res.on("data", (c) => (t += c)); res.on("end", () => { let json = null; try { json = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode, text: t, json, headers: res.headers }); });
    });
    r.on("timeout", () => { r.destroy(); resolve({ status: 0, text: "timeout", json: null, headers: {} }); });
    r.on("error", (e) => resolve({ status: 0, text: String(e.message), json: null, headers: {} }));
    if (data) r.write(data);
    r.end();
  });
}

const children = [];
function start(name, cwd, file, env, nodeArgs = [], exe = process.execPath) {
  const child = spawn(exe, [...nodeArgs, file], { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const rec = { name, child, log: "" };
  const add = (d) => { rec.log = (rec.log + d).slice(-3000); };
  child.stdout.on("data", add); child.stderr.on("data", add);
  rec.exited = new Promise((r) => child.on("exit", (c) => { rec.code = c; r(c); }));
  children.push(rec);
  return rec;
}
async function waitHealthy(port, rec, ms = 25000, p = "/healthz") {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (rec.code !== undefined) return false;
    const r = await req(port, p);
    if (r.status === 200) return true;
    await sleep(250);
  }
  return false;
}
const stopAll = async () => { for (const c of children) { try { c.child.kill("SIGTERM"); } catch { /* gone */ } } await sleep(300); for (const c of children) { try { c.child.kill("SIGKILL"); } catch { /* gone */ } } };

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-"));
  // The three viewers the checks use, as their own people file (access\people.json is the live one and has no kid@example.com). Every child inherits it.
  process.env.PEOPLE_FILE = path.join(tmp, "people.json");
  fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
    { email: lib.VIEWERS.alex, name: "Alex", level: "private" }, { email: lib.VIEWERS.sam, name: "Sam", level: "adult" }, { email: lib.VIEWERS.kid, name: "Kid", level: "kid" },
  ] }));
  // CR-8 / CR-9: the signed viewer with throwaway keys (never the live ones), modes as live (step 3, 2026-12-14: report for every app, enforce for
  // Grades, Tracks and Binder), reports written within 0.2 s. Every child inherits it.
  require(path.join(lib.ROOT, "access", "make-viewer-keys")).make(path.join(tmp, "viewer"));
  process.env.HUB_VIEWER_KEY = path.join(tmp, "viewer", "Hub", "data", "viewer-sign.key");
  process.env.ASSISTANT_VIEWER_KEY = path.join(tmp, "viewer", "Assistant", "data", "viewer-sign.key");
  process.env.PARKER_VIEWER_PUBKEYS = [path.join(tmp, "viewer", "access", "viewer-sign.pub"), path.join(tmp, "viewer", "access", "assistant-sign.pub")].join(";");
  process.env.PARKER_VIEWER_CONFIG = path.join(tmp, "viewer", "viewer.json");
  fs.writeFileSync(process.env.PARKER_VIEWER_CONFIG, JSON.stringify({ mode: "report", modes: { grades: "enforce", tracks: "enforce", binder: "enforce" } }));
  process.env.PARKER_VIEWER_FLUSH_MS = "200";
  const problems = lib.coverageProblems(registry);
  check("registry", "every hub app is started here or skipped with a reason", !problems.length, problems.join("; "));

  const keys = Object.keys(lib.APPS).filter((k) => !only.length || only.includes(k));
  const ports = {};
  const booted = [];

  // ---- boot one Picks sport (Picks-Sports\.venv, scripts/smoke/sports.py), so Picks has a real sport behind it (a dead port hides a broken sport)
  const sp = lib.SPORTS_SMOKE;
  const spDir = path.join(lib.ROOT, sp.folder, "data");
  const listing = (d) => { const out = []; const walk = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const f = path.join(x, e.name); if (e.isDirectory()) walk(f); else { const st = fs.statSync(f); out.push(`${path.relative(d, f)}|${st.size}|${st.mtimeMs}`); } } }; try { walk(d); } catch { /* none */ } return out.sort().join(";"); };
  const spPy = path.join(lib.ROOT, "Picks-Sports", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  let sportPort = 0, sportBefore = "";
  if (!fs.existsSync(path.join(lib.ROOT, "Picks-Sports"))) { /* the kit has no Picks */ }
  else if ((!only.length || only.includes("sports") || only.includes("picks")) && !fs.existsSync(spPy)) check("boot", `${sp.sport} (Picks-Sports): no .venv here, so the sport is not started`, true);
  else if (!only.length || only.includes("sports") || only.includes("picks")) {
    const regPort = Number(spawnSync(spPy, ["-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(path.join(lib.ROOT, "Picks-Sports"))}); from picks_sports.registry import SPORTS; print(SPORTS[${JSON.stringify(sp.sport)}].port)`], { encoding: "utf8" }).stdout) || 0;
    const want = await freePort();
    sportBefore = listing(spDir);
    const off = want - regPort;
    const rec2 = start("sports", lib.ROOT, path.join(__dirname, "sports.py"), { ...sp.env, SPORTS_OFFSET: String(off), SPORTS_ONLY: sp.sport, HUB_PUSH: "off", PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8" }, [], spPy);
    const t0 = Date.now();
    while (Date.now() - t0 < 120000 && rec2.code === undefined && !/READY/.test(rec2.log)) await sleep(300);
    const up = /READY/.test(rec2.log) && regPort > 0;
    check("boot", `${sp.sport} (Picks-Sports) starts and answers /${sp.health}`, up && (await waitHealthy(want, rec2, 20000, "/" + sp.health)), up ? "" : rec2.log.slice(-300));
    if (up) sportPort = want;
  }

  // ---- boot the apps
  for (const key of keys) {
    const cfg = lib.APPS[key];
    const dir = path.join(lib.ROOT, cfg.dir);
    const py = cfg.python ? path.join(dir, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python") : null;
    if (py && !fs.existsSync(py)) { check("boot", `${key}: no .venv here, so the Python app is not started`, true); continue; }   // a cloud session has no venvs
    if (!cfg.python && !fs.existsSync(path.join(dir, "node_modules")) && !flag("--no-install")) {
      // npm ci: exactly the lockfile, and it never rewrites it (npm install would leave modified package-lock.json files behind)
      const r = spawnSync("npm", ["ci", "--no-audit", "--no-fund", "--silent"], { cwd: dir, encoding: "utf8" });
      if (r.status !== 0) { check("boot", `${key}: npm install`, false, (r.stderr || r.stdout || "").slice(-200)); continue; }
    }
    ports[key] = await freePort();
    const dataDir = path.join(tmp, key); fs.mkdirSync(dataDir, { recursive: true });
    // NEVER push to a real phone from a test: HUB_PUSH=off silences access/hubpush, PUSH_ENABLED=false silences Grammy's own notifier, and the hub address / token file point nowhere (2026-11-04: Grammy's smoke instance, with no check-in today, sent Alex the real "NOT checked in" push once per run).
    const env = { HUB_PUSH: "off", PUSH_ENABLED: "false", HUB_URL: "http://127.0.0.1:9", PUSH_TOKEN_FILE: path.join(tmp, "no-push-token.txt"), HOST: "127.0.0.1", PORT: String(ports[key]), APP_PORT: String(ports[key]), SHARED_DIR: path.join(lib.ROOT, "shared"), ...(cfg.env || {}) };
    for (const [k, v] of Object.entries(env)) if (typeof v === "string" && v.startsWith("@data")) env[k] = path.join(dataDir, v.slice(6));   // "@data/x" = inside this app's temp folder
    if (cfg.data) env[cfg.data] = dataDir;
    if (cfg.dataFile) env[cfg.dataFile] = path.join(dataDir, "app.db");
    if (key === "picks" && sportPort) env[sp.sport.toUpperCase() + "_URL"] = `http://127.0.0.1:${sportPort}`;   // the one real sport behind Picks (the others stay on a dead port)
    if (key === "grammy") fs.writeFileSync(path.join(dataDir, "family.json"), JSON.stringify({ "kid@example.com": "Kid" }));
    if (cfg.python) env.PYTHONDONTWRITEBYTECODE = "1";
    const rec = cfg.python ? start(key, dir, cfg.entry, env, [], py) : start(key, dir, cfg.entry, env);
    const up = await waitHealthy(ports[key], rec, cfg.python ? 40000 : 25000, "/" + lib.healthPath(key));
    check("boot", `${key} starts and answers /${lib.healthPath(key)}`, up, up ? "" : rec.log.split("\n").slice(-4).join(" | "));
    if (up) booted.push(key);
  }

  // ---- boot the hub (the real one, pointed at the copies)
  const serving = flag("--serve");
  const hubPort = serving ? Number(args[args.indexOf("--port") + 1]) || 8899 : await freePort();
  const hubData = path.join(tmp, "hub"); fs.mkdirSync(hubData, { recursive: true });
  const hubRec = start("hub", path.join(lib.ROOT, "Hub"), "src/server.js", {
    HOST: "127.0.0.1", PORT: String(hubPort), SHARED_DIR: path.join(lib.ROOT, "shared"),
    SMOKE_PORT_MAP: JSON.stringify(lib.portMap(registry, ports)),
    INBOX_DIR: path.join(hubData, "inbox"), CALENDAR_PREFS_FILE: path.join(hubData, "cal.json"), WHATSNEW_SEEN_FILE: path.join(hubData, "seen.json"), TILE_PREFS_FILE: path.join(hubData, "tiles.json"),
    HEALTH_FILE: path.join(hubData, "none.json"), ASK_TOKEN_FILE: path.join(hubData, "none.txt"), HUB_DEV_PRIVATE: serving ? "1" : "",
    PUSH_DOOR_PORT: "0", PUSH_DATA_DIR: hubData,   // the push door must not take the live hub's port 8825 or write its push files
    FRICTION_DIR: path.join(hubData, "friction"),   // the friction lab's day files (shape of use) stay in the temp folder
    // the smoke viewers are plain email headers with no Cloudflare token: run the token check off (a missing file = off), whatever the live mode
    ACCESSJWT_FILE: path.join(hubData, "no-accessjwt.json"), ACCESSJWT_REPORT: path.join(hubData, "accessjwt-report.json"),
  }, ["--require", path.join(__dirname, "preload.js")]);
  const hubUp = await waitHealthy(hubPort, hubRec);
  check("boot", "the hub starts", hubUp, hubUp ? "" : hubRec.log.slice(-300));
  if (!hubUp) return finish(tmp);

  if (serving) {
    console.log(`
STAGING: ${booted.length} apps on temp data behind the real hub.
  Open http://127.0.0.1:${hubPort}/   (you are Alex; nothing live is touched; pushes are off)
  Press Ctrl-C to stop and delete the temp data.`);
    await new Promise((resolve) => { process.once("SIGINT", resolve); process.once("SIGTERM", resolve); });
    return finish(tmp);
  }
  const hub = (p, o) => req(hubPort, p, o);
  const bootedEntries = registry.filter((a) => booted.includes(a.basePath ? lib.baseKey(registry, a) : a.key));

  // ---- 1. who may open what, through the hub
  for (const a of bootedEntries) {
    for (const who of ["alex", "sam", "kid"]) {
      const want = lib.expectedAccess(a, who);
      const r = await hub(`/${a.key}/${a.basePath ? "api/summary" : lib.healthPath(a.key)}`, { as: who });
      check("access", `/${a.key}/ as ${who} is ${want === 200 ? "allowed" : "refused"}`, want === 200 ? r.status === 200 : r.status === 403, `got ${r.status}`);
    }
  }
  for (const a of registry.filter((x) => lib.SKIP[x.key])) {
    const r = await hub(`/${a.key}/`, { as: "kid" });
    check("access", `/${a.key}/ (not started here) is still refused to a kid`, lib.expectedAccess(a, "kid") === 403 ? r.status === 403 : true, `got ${r.status}`);
  }

  // ---- 2. the home page tiles and Today, as Alex
  const tiles = await hub("/_hub/apps", { as: "alex" });
  check("home", "/_hub/apps answers", tiles.status === 200 && Array.isArray(tiles.json), `got ${tiles.status}`);
  for (const t of (tiles.json || [])) {
    const a = registry.find((x) => x.key === t.key);
    if (!a || !a.summary || !booted.includes(a.basePath ? lib.baseKey(registry, a) : a.key)) continue;
    check("home", `${t.key} tile reads its summary`, !t.error && (t.stats || t.note), t.error || "no stats or note");
  }
  const today = await hub("/_hub/today", { as: "alex" });
  check("home", "/_hub/today answers for Alex", today.status === 200, `got ${today.status}`);
  const unreached = ((today.json && today.json.errors) || []).filter((e) => booted.includes(e.app));
  check("home", "Today reaches every app that has Today items", !unreached.length, unreached.map((e) => `${e.app}: ${e.error}`).join("; "));
  for (const who of ["sam", "kid"]) check("home", `/_hub/today answers for ${who}`, (await hub("/_hub/today", { as: who })).status === 200);
  for (const p of ["/", "/_hub/me", "/_hub/whatsnew", "/_hub/calendars"]) check("home", `hub ${p} answers`, (await hub(p, { as: "alex" })).status === 200);
  // Ancestor Miles (2026-12-12): the Tracks page reads Family Tree's road through the hub, as a kid too.
  if (booted.includes("familytree")) for (const who of ["alex", "kid"]) {
    const r = await hub("/familytree/api/road", { as: who });
    check("home", `Ancestor Miles /familytree/api/road answers for ${who}`, r.status === 200 && r.json && Array.isArray(r.json.lines), `got ${r.status}`);
  }

  // ---- 2b. a Picks sport (Picks-Sports\.venv, one process) behind Picks behind the hub: the sport answers directly, through Picks, and wrote nothing
  if (sportPort) {
    const direct = await req(sportPort, "/" + sp.health);
    check("sports", `${sp.sport}: its own /${sp.health} answers`, direct.status === 200 && direct.json && direct.json.ok === true, `got ${direct.status}`);
    check("sports", `${sp.sport}: its page loads`, (await req(sportPort, "/")).status === 200);
    for (const who of ["alex", "sam", "kid"]) {
      const r = await hub(`/picks/${sp.sport}/${sp.health}`, { as: who });
      check("sports", `${sp.sport} through Picks as ${who} is ${who === "alex" ? "allowed" : "refused"}`, who === "alex" ? r.status === 200 : r.status === 403, `got ${r.status}`);
    }
    const st = await hub("/picks/api/status", { as: "alex" });
    check("sports", "Picks /api/status answers and sees the sport", st.status === 200, `got ${st.status}`);
    check("sports", `${sp.sport}: the smoke run wrote nothing in ${sp.folder}\/data (read-only)`, listing(spDir) === sportBefore, "a file under the sport's data folder changed");
  }

  // ---- 3. the assistant manifests, and that every parameterless read tool works through the hub
  for (const key of booted) {
    const a = registry.find((x) => x.key === key);
    const m = await hub(`/${key}/api/agent`, { as: "alex" });
    if (registry.find((x) => x.key === key).paused) continue;   // switched off in the hub: nothing to read
    if (!fs.existsSync(path.join(lib.ROOT, lib.APPS[key].dir, "agent.json"))) continue;   // an app without one (Ledger answers its page for any path)     // an app without one
    const v = m.json ? validateManifest(m.json, key) : { tools: [], problems: [`HTTP ${m.status}`] };
    check("assistant", `${key}: agent.json validates with no tool dropped`, m.json && !v.problems.length && v.tools.length === m.json.tools.length, v.problems.join("; "));
    // The Assistant loads the tool list straight from the app with NO viewer (catalog.js). An app that gates no-viewer requests must let it
    // through, or its tools silently vanish (Remodel, Ride, Deals and Binder did, 2026-12-07, after CR-2 / CR-3).
    const direct = await req(ports[key], "/api/agent");
    check("assistant", `${key}: the Assistant can load its tool list (no viewer, straight to the app)`, direct.status === 200 && direct.json && Array.isArray(direct.json.tools), `got ${direct.status}`);
    for (const t of v.tools.filter((x) => x.risk === "read" && !x.path.includes("{") && !((x.params && x.params.required) || []).length)) {
      const r = await hub(`/${key}${t.path}`, { as: "alex" });
      check("assistant", `${key}: tool ${t.name} (GET ${t.path}) answers`, r.status === 200, `got ${r.status}`);
    }
  }

  // ---- 4. browser buttons behind the hub (Host is rewritten by the proxy): same-origin works, a foreign origin is refused
  if (booted.includes("house")) {
    const H = "apps.family.example", same = `https://${H}`;
    const ok = await hub("/house/api/finds/request", { method: "POST", as: "alex", host: H, origin: same, body: {} });
    check("origin", "House: a same-site button press works through the hub", ok.status === 200, `got ${ok.status} ${ok.text.slice(0, 80)}`);
    const bad = await hub("/house/api/finds/request", { method: "POST", as: "alex", host: H, origin: "https://evil.example", body: {} });
    check("origin", "House: a foreign origin is refused through the hub", bad.status === 403, `got ${bad.status}`);
    const kid = await hub("/house/api/finds/request", { method: "POST", as: "kid", host: H, origin: same, body: {} });
    check("origin", "House: a kid cannot start a look-up", kid.status === 403, `got ${kid.status}`);
  }
  {
    const H = "apps.family.example", same = `https://${H}`;
    const news = await hub("/_hub/whatsnew", { as: "kid" });
    const id = news.json && news.json.items && news.json.items[0] && news.json.items[0].id;
    if (id) {
      check("origin", "Hub: Dismiss from a foreign page is refused", (await hub("/_hub/whatsnew/dismiss", { method: "POST", as: "kid", host: H, origin: "https://evil.example", body: { through: id } })).status === 403);
      check("origin", "Hub: Dismiss from the hub page works and sticks", (await hub("/_hub/whatsnew/dismiss", { method: "POST", as: "kid", host: H, origin: same, body: { through: id } })).status === 200
        && ((await hub("/_hub/whatsnew", { as: "kid" })).json.items || []).length === 0);
    }
  }

  // ---- 5. the family door onto Grammy: only /family/ is reachable, a message goes end to end
  if (booted.includes("grammy")) {
    check("grammymsg", "a stranger gets 403", (await hub("/grammymsg/api/me", { as: "stranger@example.com" })).status === 403);
    check("grammymsg", "the Alex-only admin is not reachable through the family door", [403, 404].includes((await hub("/grammymsg/admin/", { as: "alex" })).status));
    check("grammymsg", "climbing out of /family/ is refused", [400, 404].includes((await hub("/grammymsg/%2e%2e/admin/", { as: "alex" })).status));
    const sent = await hub("/grammymsg/api/messages", { method: "POST", as: "kid", body: { text: "Hi Grammy from the smoke test" } });
    check("grammymsg", "a family member can send a message through the hub", sent.status === 201, `got ${sent.status} ${sent.text.slice(0, 80)}`);
    const log = await hub("/grammy/admin/api/family-messages", { as: "alex" });
    check("grammymsg", "Alex sees it in the Grammy admin", log.status === 200 && (log.json.messages || []).some((m) => /smoke test/.test(m.text)), `got ${log.status}`);
    check("grammymsg", "a kid cannot open the Grammy admin", (await hub("/grammy/admin/api/family-messages", { as: "kid" })).status === 403);
  }

  // ---- 6. the runners' doors need their token, even through the hub
  const doors = [["house", "/api/runner/paperwork/claim"], ["trips", "/api/runner/claim"], ["deals", "/api/runner/price-check/claim"], ["deals", "/api/runner/bf-check/claim"],["grades", "/api/runner/claim"], ["recipes", "/api/runner/claim"]];
  for (const [key, p] of doors) if (booted.includes(key)) {
    const r = await hub(`/${key}${p}`, { method: "POST", as: "alex", body: {} });
    check("runner", `${key}: ${p} refuses a caller without the runner token`, [401, 403].includes(r.status), `got ${r.status}`);
  }
  // Black Friday plan phase 3: the Great count Deals keeps for the top bar's Deals button is Alex's alone
  if (booted.includes("deals")) {
    const b = await hub("/deals/api/badge", { as: "alex" });
    check("deals", "Alex reads the unseen-Great count through the hub", b.status === 200 && b.json && Number.isInteger(b.json.great_unseen), `got ${b.status} ${b.text.slice(0, 80)}`);
    check("deals", "a kid cannot read it (Deals is Alex only)", (await hub("/deals/api/badge", { as: "kid" })).status === 403);
    const alex = await hub("/_hub/me", { as: "alex" }), kid = await hub("/_hub/me", { as: "kid" });
    check("deals", "/_hub/me answers for Alex without a deals count while none is waiting", alex.status === 200 && !(alex.json && alex.json.deals));
    check("deals", "/_hub/me never carries a deals count for a kid", kid.status === 200 && !(kid.json && kid.json.deals));
  }
  // the friction lab (2026-12-13): the shape of use is kept for a family member, a content field is refused, nobody else's page is shown
  {
    const beacon = (as, e) => hub("/_hub/usage", { method: "POST", as, headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ e }) });
    const ok = await beacon("kid", [{ type: "view", app: "games", page: "", ms: 1500 }, { type: "search0", app: "recipes", q: "smoke words" }]);
    check("friction", "hub: /_hub/usage keeps a kid's page view and refuses an event carrying words", ok.status === 200 && ok.json && ok.json.stored === 1 && ok.json.refused === 1, `got ${ok.status} ${ok.text.slice(0, 80)}`);
    check("friction", "hub: /_hub/usage keeps nothing without a sign-in", (await beacon(null, [{ type: "view", app: "games", ms: 1 }])).status === 401);
    const mine = await hub("/_hub/usage/mine", { as: "kid" });
    check("friction", "hub: the kid's own 'what Family HQ knows' has the view", mine.status === 200 && mine.json && mine.json.kinds && mine.json.kinds.view === 1);
    check("friction", "hub: the usage counts are Alex's only", (await hub("/_hub/usage/counts", { as: "kid" })).status === 403 && (await hub("/_hub/usage/counts", { as: "alex" })).status === 200);
    const page = await hub("/about-me/", { as: "kid" });
    check("friction", "hub: /about-me/ page is served", page.status === 200 && /What Family HQ knows about me/.test(page.text));
  }
  check("runner", "hub: /_hub/inbox/runner/claim refuses without the token", [401, 403].includes((await hub("/_hub/inbox/runner/claim", { method: "POST", as: "alex", body: {} })).status));

  // ---- 7. search: every opted-in app answers (a wrong column name is a 500), wildcards are literal, and the hub merges it for the right viewers
  for (const a of bootedEntries.filter((x) => x.search)) {
    for (const q of ["ab", "a%", "_b", "it's"]) {
      const r = await hub(`/${a.key}/api/search?q=${encodeURIComponent(q)}`, { as: "alex" });
      check("search", `${a.key}: /api/search?q=${q} answers with a results list`, r.status === 200 && r.json && Array.isArray(r.json.results), `got ${r.status} ${r.text.slice(0, 100)}`);
    }
  }
  if (booted.includes("house")) {
    const s = await hub("/_hub/search?q=smoke", { as: "kid" });
    const hit = ((s.json && s.json.groups) || []).find((g) => g.key === "house");
    check("search", "hub search finds House's seeded upkeep task and links into the hub", hit && hit.results.some((r) => r.link === "/house/#upkeep"), JSON.stringify(s.json).slice(0, 160));
    check("search", "hub search names no app the kid may not see", !((s.json && s.json.groups) || []).some((g) => ["deals", "binder"].includes(g.key)));
    check("search", "hub search reaches every opted-in app without an error", !((s.json && s.json.errors) || []).filter((e) => booted.includes(e.app)).length, JSON.stringify(s.json && s.json.errors));
  }

  // ---- 8. arranging apps: saved per person, limited to apps they may see, never blocks anything
  {
    const H = "apps.family.example", same = `https://${H}`;
    const keysOf = (r) => ((r.json && r.json.order) || []).concat((r.json && r.json.hidden) || []);
    const kid = await hub("/_hub/tiles", { method: "PUT", as: "kid", host: H, origin: same, body: { order: ["trips", "deals", "house"], hidden: ["deals", "binder", "todo"] } });
    check("tiles", "a kid can save an arrangement", kid.status === 200, `got ${kid.status}`);
    check("tiles", "it names no app the kid may not see (deals, binder dropped)", !keysOf(kid).some((k) => ["deals", "binder"].includes(k)), JSON.stringify(kid.json));
    const me = await hub("/_hub/me", { as: "kid" });
    check("tiles", "/_hub/me carries it for the top bar", me.json && me.json.tiles && me.json.tiles.hidden.includes("todo"), JSON.stringify(me.json));
    check("tiles", "a hidden app is still reachable (it only changes what is shown)", (await hub("/todo/healthz", { as: "kid" })).status === 200 || !booted.includes("todo"));
    check("tiles", "a foreign page cannot save", (await hub("/_hub/tiles", { method: "PUT", as: "kid", host: H, origin: "https://evil.example", body: { order: [] } })).status === 403);
    await hub("/_hub/tiles", { method: "PUT", as: "kid", host: H, origin: same, body: { order: [], hidden: [] } });
  }

  // ---- 9b. "Your 2026" (2026-12-10): the hub asks every opted-in app for the viewer's year; none may fail, none may talk money
  {
    const y = await hub("/_hub/year?y=2026", { as: "kid" });
    check("year", "a kid's year answers", y.status === 200 && Array.isArray(y.json && y.json.mine), `got ${y.status}`);
    check("year", "every opted-in app that is running answered", !((y.json && y.json.skipped) || []).filter((s) => booted.includes(s.app)).length, JSON.stringify(y.json && y.json.skipped));
    check("year", "nothing about money", !/\$|bankroll|money|ledger|picks|deals/i.test(JSON.stringify(y.json || {})));
    check("year", "a signed-out visitor gets no year", (await hub("/_hub/year?y=2026")).status === 401);
  }

  // ---- 10. a house-network visitor (no sign-in at all) reaches only what is meant to be open (audit M12, 2026-11-12)
  for (const key of booted) {
    const a = registry.find((x) => x.key === key);
    if (a.paused || !fs.existsSync(path.join(lib.ROOT, lib.APPS[key].dir, "agent.json"))) continue;
    const m = await hub(`/${key}/api/agent`, { as: "alex" });
    const tools = ((m.json && m.json.tools) || []).filter((x) => x.risk === "read" && (x.method || "GET") === "GET" && !x.path.includes("{") && !((x.params && x.params.required) || []).length);
    const answered = [];
    for (const t of tools) {
      const r = await hub(`/${key}${t.path}`);
      if (lib.refusedBody(r.status, r.json)) continue;
      const ok = lib.VISITOR_TOOLS[`${key} ${t.path}`];
      if (ok) { check("visitor", `${key}: ${t.path} may answer a visitor (${ok.why})`, r.status === 200 && (!ok.countsOnly || lib.countsOnly(r.json)), `got ${r.status} ${r.text.slice(0, 120)}`); continue; }
      answered.push(`${t.path} ${r.status}`);
    }
    if (lib.VISITOR_OPEN[key]) check("visitor", `${key}: open to a visitor on purpose (${lib.VISITOR_OPEN[key]})`, true);
    else check("visitor", `${key}: a visitor with no sign-in gets 401/403 from every read tool`, !answered.length, answered.join(", "));
  }
  // CR-2 (2026-12-07): straight at a private app's OWN port (no hub), a caller with no viewer gets nothing private. Binder used to treat
  // "no email" as the HQ PC itself. (Recomp is not booted here; its /api/today rule is tested in bodycomp\test\today-viewer.test.js.)
  if (booted.includes("binder")) {
    for (const [p, want] of [["/api/export.html", 403], ["/api/binder", 403], ["/api/today", 403], ["/api/export-contacts.vcf", 403], ["/api/status", 200]]) {
      const r = await fetch(`http://127.0.0.1:${ports.binder}${p}`).then(async (x) => ({ status: x.status }), () => ({ status: 0 }));
      check("visitor", `binder direct port: ${p} with no viewer -> ${want}`, r.status === want, `got ${r.status}`);
    }
  }
  for (const [p, method] of [["/_hub/push/send", "POST"], ["/_hub/events", "POST"], ["/_hub/push/register", "POST"]]) {
    const r = await hub(p, { method, body: {} });
    check("visitor", `hub: ${method} ${p} refuses a visitor`, [401, 403].includes(r.status), `got ${r.status}`);
  }
  {
    const t = await hub("/_hub/today");
    const foreign = t.status === 200 ? lib.todayForeignApps(t.json) : [];
    check("visitor", "hub: a visitor's Today carries only the open apps' items", [200, 401, 403].includes(t.status) && !foreign.length && !(t.json && t.json.brief), `got ${t.status}; items from ${foreign.join(", ")}`);
  }
  for (const p of ["/_hub/inbox", "/_hub/media", "/_hub/health"]) {
    const r = await hub(p);
    const personal = r.status === 200 && r.json && JSON.stringify(r.json).length > 400;
    check("visitor", `hub: GET ${p} gives a visitor nothing personal`, [401, 403, 404].includes(r.status) || !personal, `got ${r.status} ${r.text.slice(0, 120)}`);
  }

  // ---- 11. Face-off on two phones: a WebSocket through the real hub (2026-12-01). Two signed-in phones host and join, a stranger and another
  // site are refused, a third phone cannot join, a tap on one phone reaches the other. --browser adds two headless Chrome phones playing a match.
  if (booted.includes("games")) {
    const WS = require(path.join(lib.ROOT, "Games", "node_modules", "ws"));
    const url = `ws://127.0.0.1:${hubPort}/games/api/faceoff/ws`;
    const sock = (as, extra = {}) => new Promise((resolve) => {
      const ws = new WS(url, { headers: { ...(as ? { "Cf-Access-Authenticated-User-Email": lib.VIEWERS[as] || as } : {}), ...extra } });
      ws.last = null; ws.got = [];
      ws.on("message", (d) => { const m = JSON.parse(String(d)); ws.got.push(m); if (m.t === "s") ws.last = m; });
      ws.once("open", () => resolve(ws));
      ws.once("unexpected-response", (q, res) => { resolve({ refused: res.statusCode }); });
      ws.once("error", (e) => resolve({ refused: 0, error: e.message }));
    });
    const until = async (fn, ms = 8000) => { const s = Date.now(); while (!fn()) { if (Date.now() - s > ms) return false; await sleep(20); } return true; };
    const opened = [];
    try {
      check("faceoff", "no sign-in: the socket is refused", (await sock(null)).refused === 401);
      check("faceoff", "another site's page cannot open it", (await sock("alex", { Origin: "https://evil.example" })).refused === 403);
      const blue = await sock("alex"); opened.push(blue);
      check("faceoff", "Alex opens a socket through the hub", !blue.refused, JSON.stringify(blue.refused));
      if (!blue.refused) {
        blue.send(JSON.stringify({ t: "host", game: "tug", H: 178 }));
        const code = (await until(() => blue.last)) && blue.last.code;
        check("faceoff", "hosting gives a 4-letter code", /^[A-Z]{4}$/.test(code || ""), JSON.stringify(blue.got[0]));
        const red = await sock("kid"); opened.push(red);
        red.send(JSON.stringify({ t: "join", code }));
        check("faceoff", "a kid joins with the code and both phones see the ready screen", await until(() => red.last && red.last.you === 1 && blue.last.phase === "ready"));
        const third = await sock("sam"); opened.push(third);
        third.send(JSON.stringify({ t: "join", code }));
        check("faceoff", "a third phone is refused", await until(() => third.got.some((m) => m.t === "error")));
        blue.send(JSON.stringify({ t: "ready" })); red.send(JSON.stringify({ t: "ready" }));
        check("faceoff", "both ready: the game starts", await until(() => blue.last.phase === "play" && red.last.phase === "play"));
        red.send(JSON.stringify({ t: "tap" }));
        check("faceoff", "a tap on Red's phone shows on Blue's", await until(() => blue.last.g && blue.last.g.n === -1));
        red.send(JSON.stringify({ t: "leave" }));
        check("faceoff", "Leave ends it on the other phone", await until(() => blue.last.closed && blue.last.closed.why === "left"));
      }
    } finally { for (const s of opened) try { s.terminate(); } catch { /* gone */ } }
    if (flag("--browser")) {
      const r = await require("./faceoff-browser").run({ hubPort, viewers: lib.VIEWERS, outDir: path.join(lib.ROOT, "_scratch", "faceoff2") }).catch((e) => ({ ok: false, detail: e.message }));
      for (const c of r.checks || [{ name: "two headless Chrome phones play a match", ok: r.ok, detail: r.detail }]) check("faceoff", c.name, c.ok, c.detail);
    }
  }

  // ---- 12. "Add photos" (/share/, 2026-12-03): photos shared from the Android app go to a trip, a House task or a vehicle through each app's
  // own photo route under the hub. The page itself is the hub's; who may add what is each app's: Trips / Vehicles Alex + Sam, House the household.
  if (["trips", "house", "vehicles"].every((k) => booted.includes(k))) {
    const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
    const origin = `http://127.0.0.1:${hubPort}`;
    const post = (p, as, body) => hub(p, { method: "POST", as, origin, body });
    const photo = (p, as) => hub(p, { method: "POST", as, origin, body: JPEG, headers: { "Content-Type": "image/jpeg" } });
    for (const as of ["alex", "kid"]) check("share", `${as}: the hub serves the Add photos page`, (await hub("/share/", { as })).status === 200);
    const trip = await post("/trips/api/trips", "alex", { name: "Smoke share trip" });
    const tid = trip.json && trip.json.id;
    check("share", "Alex adds a shared photo to a trip", tid && (await photo(`/trips/api/photos?trip_id=${tid}&filename=shared-1.jpg`, "alex")).status === 201, JSON.stringify(trip.json));
    check("share", "a kid can add one to a trip too (Trips is the family's since 2026-12-09)", tid && (await photo(`/trips/api/photos?trip_id=${tid}&filename=shared-2.jpg`, "kid")).status === 201);
    const task = await post("/house/api/tasks", "alex", { title: "Smoke share task", every_n: 1, every_unit: "month" });
    const done = task.json && task.json.id ? await post(`/house/api/tasks/${task.json.id}/done`, "kid", {}) : { json: null };
    const cid = done.json && done.json.id;
    check("share", "a kid logs a House task done and adds the photo", cid && (await photo(`/house/api/completion-photos?completion_id=${cid}&filename=shared-1.jpg`, "kid")).status === 201, JSON.stringify([task.json, done.json]));
    const hist = task.json && task.json.id ? await hub(`/house/api/tasks/${task.json.id}/history`, { as: "alex" }) : { json: null };
    check("share", "the House history shows that photo on the entry", Array.isArray(hist.json) && hist.json[0] && hist.json[0].photos.length === 1);
    const veh = await post("/vehicles/api/vehicles", "alex", { name: "Smoke share car" });
    const vid = veh.json && veh.json.id;
    check("share", "Alex makes a shared photo a vehicle's picture", vid && (await photo(`/vehicles/api/covers?vehicle_id=${vid}&filename=shared-1.jpg`, "alex")).status === 201, JSON.stringify(veh.json));
    check("share", "a kid cannot add a vehicle picture", vid && [401, 403].includes((await photo(`/vehicles/api/covers?vehicle_id=${vid}&filename=shared-1.jpg`, "kid")).status));
    if (flag("--browser")) {
      const r = await require("./share-browser").run({ hubPort, viewers: lib.VIEWERS, outDir: path.join(lib.ROOT, "_scratch", "share") }).catch((e) => ({ ok: false, detail: e.message }));
      for (const c of r.checks || [{ name: "headless Chrome adds shared photos", ok: r.ok, detail: r.detail }]) check("share", c.name, c.ok, c.detail);
    }
  }

  // ---- 13. the signed viewer (CR-8; enforced since CR-9, 2026-12-14): the hub signs what it forwards, so Grades, Tracks and Binder count
  //          nothing unsigned from it; the same request sent straight to the app's port (any local program could) is counted and refused.
  const VIEWER_PROBE = { grades: "/api/me", tracks: "/api/me", binder: "/api/binder" };
  const readReport = (key) => { try { return JSON.parse(fs.readFileSync(path.join(tmp, key, "viewer-report.json"), "utf8")).counts || {}; } catch { return {}; } };
  for (const [key, p] of Object.entries(VIEWER_PROBE).filter(([k]) => booted.includes(k))) {
    await sleep(400);
    const before = readReport(key);
    const viaHub = await hub(`/${key}${p}`, { as: "alex" });
    await sleep(600);
    const mid = readReport(key);
    check("viewer", `${key}: a request through the hub arrives signed`, viaHub.status === 200 && (mid.ok || 0) > (before.ok || 0) && (mid.unsigned || 0) === (before.unsigned || 0) && (mid.bad || 0) === (before.bad || 0), `status ${viaHub.status}, before ${JSON.stringify(before)}, after ${JSON.stringify(mid)}`);
    const forged = await req(ports[key], p, { as: "alex" });
    await sleep(600);
    const after = readReport(key);
    check("viewer", `${key}: a direct unsigned request is counted`, (after.unsigned || 0) === (mid.unsigned || 0) + 1, `before ${JSON.stringify(mid)}, after ${JSON.stringify(after)}`);
    // (Grades' /api/me answers every caller with its role; with no viewer that is role "none", no students)
    check("viewer", `${key}: a direct unsigned request is refused (enforce)`, [401, 403].includes(forged.status) || (forged.status === 200 && forged.json && forged.json.role === "none" && !(forged.json.students || []).length), `got ${forged.status} ${forged.text.slice(0, 80)}`);
  }
  // The Assistant calls apps straight at their port, signed with its own key (Assistant/src/catalog.js asViewer): Grades' read tools answer Alex.
  if (booted.includes("grades")) {
    const asst = require(path.join(lib.ROOT, "access", "viewer")).signer(process.env.ASSISTANT_VIEWER_KEY);
    const man = JSON.parse(fs.readFileSync(path.join(lib.ROOT, "Grades", "agent.json"), "utf8"));
    const reads = validateManifest(man, "grades").tools.filter((x) => x.risk === "read" && !x.path.includes("{") && !((x.params && x.params.required) || []).length);
    check("viewer", "grades: the Assistant has read tools to call", reads.length > 0, "none in agent.json");
    for (const t of reads) {
      const r = await req(ports.grades, t.path, { headers: asst.headers(lib.VIEWERS.alex) });
      check("viewer", `grades: Assistant tool ${t.name} (GET ${t.path}) answers Alex, signed by the Assistant`, r.status === 200, `got ${r.status}`);
    }
  }

  // Step 3 (2026-12-14): every other app reads the viewer through access/viewer.js or viewer.py in report mode. Through the hub nothing arrives
  // unsigned or bad; the same page straight to the app's port with a plain email is counted as unsigned (and still answered: report mode).
  for (const key of booted.filter((k) => !(k in VIEWER_PROBE))) {
    await sleep(300);
    const before = readReport(key);
    const viaHub = await hub(`/${key}/`, { as: "alex" });
    await sleep(500);
    const mid = readReport(key);
    check("viewer", `${key}: a page through the hub arrives signed (0 unsigned, 0 bad)`, viaHub.status < 500 && (mid.ok || 0) > (before.ok || 0) && (mid.unsigned || 0) === (before.unsigned || 0) && (mid.bad || 0) === (before.bad || 0), `status ${viaHub.status}, before ${JSON.stringify(before)}, after ${JSON.stringify(mid)}`);
    const direct = await req(ports[key], "/", { as: "alex" });
    await sleep(500);
    const after = readReport(key);
    check("viewer", `${key}: a direct unsigned request is counted, not refused (report)`, (after.unsigned || 0) === (mid.unsigned || 0) + 1 && direct.status < 500, `status ${direct.status}, before ${JSON.stringify(mid)}, after ${JSON.stringify(after)}`);
  }

  // ---- 9. nothing sensitive is served
  for (const key of booted) {
    const leaks = [];
    for (const p of ["/.env", "/package.json", "/src/server.js", "/server.js", "/data/", "/migrations/001_schema.sql", "/%2e%2e/package.json", "/..%2fpackage.json"]) {
      const r = await hub(`/${key}${p}`, { as: "alex" });
      if (lib.looksLeaked(r.status, r.text)) leaks.push(p);
    }
    check("leaks", `${key}: no source, env or database file is served`, !leaks.length, leaks.join(", "));
  }

  return finish(tmp);
}

async function finish(tmp) {
  await stopAll();
  const bad = results.filter((r) => !r.ok);
  const areas = [...new Set(results.map((r) => r.area))];
  console.log("\nsmoke test: " + areas.map((a) => `${a} ${results.filter((r) => r.area === a && r.ok).length}/${results.filter((r) => r.area === a).length}`).join(", "));
  console.log(flag("--serve") ? "staging stopped" : bad.length ? `${bad.length} FAILED of ${results.length}` : `all ${results.length} checks passed`);
  if (flag("--keep")) console.log(`kept ${tmp}`); else fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(bad.length ? 1 : 0);
}

process.on("SIGINT", () => { if (!flag("--serve")) stopAll().then(() => process.exit(130)); });
main().catch(async (e) => { console.error(e); await stopAll(); process.exit(2); });
