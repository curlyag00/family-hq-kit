const test = require("node:test");
const assert = require("node:assert");
const http = require("http");

// A fake app to proxy to: echoes the path, sets a cookie, redirects.
const fake = http.createServer((req, res) => {
  if (req.url === "/go") { res.writeHead(302, { Location: "/login" }); return res.end(); }
  if (req.url === "/app.js") { res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "public, max-age=0", Expires: "x" }); return res.end("1"); }
  if (req.url === "/v.js") { res.writeHead(200, { "Content-Type": "text/javascript", "Cache-Control": "public, max-age=31536000, immutable" }); return res.end("1"); }
  if (req.url === "/api/today") {
    const d = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ items: [
      { id: "late", title: "Late", due: d(-3), tone: "bad", link: "#x", actions: [{ label: "Done", method: "POST", path: "api/t/1/done", body: {}, undo: { method: "DELETE", path: "api/c/{id}" } }] },
      { id: "now", title: "Now", due: d(0), link: "../other/" },
      { id: "soon", title: "Soon", due: d(5), link: "" },
      { id: "far", title: "Far", due: d(30), link: "" },
      { id: "who", title: req.headers["cf-access-authenticated-user-email"] || "nobody", due: d(1) },
    ] }));
  }
  if (req.url === "/i.png") { res.writeHead(200, { "Content-Type": "image/png" }); return res.end("1"); }
  res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": ["session=abc; Path=/; HttpOnly", "x=1"] });
  res.end(JSON.stringify({ path: req.url, prefix: req.headers["x-forwarded-prefix"], email: req.headers["cf-access-authenticated-user-email"] || null }));
});

const fs = require("fs");
const os = require("os");
const path = require("path");
const HEALTH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hub-")), "health.json");
process.env.HEALTH_FILE = HEALTH;
const MEDIA = path.join(path.dirname(HEALTH), "media.json");
process.env.MEDIA_FILE = MEDIA;
const AUDIT = path.join(path.dirname(HEALTH), "media-audit.json");
process.env.MEDIA_AUDIT_FILE = AUDIT;
const MANIFEST = path.join(path.dirname(HEALTH), "media-manifest.json");
process.env.MEDIA_MANIFEST_FILE = MANIFEST;
// Keep Today off the real Google calendars: on the HQ PC the default key and prefs files exist.
process.env.CALENDAR_KEY_FILE = path.join(path.dirname(HEALTH), "no-key.json");
process.env.CALENDAR_PREFS_FILE = path.join(path.dirname(HEALTH), "calendar-prefs.json");

// A stand-in for the household assistant service: records what the hub sends it.
const askSeen = [];
const askStub = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    askSeen.push({ method: req.method, url: req.url, token: req.headers["x-hub-token"], viewer: req.headers["x-viewer-email"], body: body ? JSON.parse(body) : undefined });
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/ask-quota") return res.end(JSON.stringify({ used: 1, limit: 5, left: 4, house_left: 30, paused: false }));
    if (req.url === "/api/ask") return res.writeHead(202).end(JSON.stringify({ id: "0123456789abcdef", position: 1 }));
    if (req.url.startsWith("/api/ask/")) return res.end(JSON.stringify({ state: "done", answer: "Two things are overdue." }));
    res.writeHead(404).end("{}");
  });
});
const ASK_TOKEN = path.join(path.dirname(HEALTH), "hub-token.txt");
fs.writeFileSync(ASK_TOKEN, "the-hub-token");
process.env.ASK_TOKEN_FILE = ASK_TOKEN;

let hub, base;
const ALEX = { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } };
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  await new Promise((r) => askStub.listen(0, "127.0.0.1", r));
  process.env.ASK_URL = `http://127.0.0.1:${askStub.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "pub", name: "Pub", target: `http://127.0.0.1:${fake.address().port}`, private: false, today: "/api/today" });
  apps.push({ key: "priv", name: "Priv", target: `http://127.0.0.1:${fake.address().port}`, private: true, today: "/api/today" });
  apps.push({ key: "adult", name: "Adult", target: `http://127.0.0.1:${fake.address().port}`, private: false, adults: true, today: "/api/today" });
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); askStub.close(); });

test("strips the prefix and passes the Access header through", async () => {
  const r = await fetch(`${base}/pub/api/x?y=1`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } });
  const j = await r.json();
  assert.deepStrictEqual(j, { path: "/api/x?y=1", prefix: "/pub", email: "kid@example.com" });
});

test("scopes cookies and redirects to the app's prefix", async () => {
  const r = await fetch(`${base}/pub/`);
  assert.deepStrictEqual(r.headers.getSetCookie(), ["session=abc; Path=/pub/; HttpOnly", "x=1; Path=/pub/"]);
  const g = await fetch(`${base}/pub/go`, { redirect: "manual" });
  assert.strictEqual(g.headers.get("location"), "/pub/login");
});

test("bare /key redirects to /key/", async () => {
  const r = await fetch(`${base}/pub`, { redirect: "manual" });
  assert.strictEqual(r.status, 302);
  assert.strictEqual(r.headers.get("location"), "/pub/");
  const q = await fetch(`${base}/pub?a=1`, { redirect: "manual" });
  assert.strictEqual(q.headers.get("location"), "/pub/?a=1");
  const ok = await fetch(`${base}/pub/`, { redirect: "manual" });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual((await ok.json()).path, "/");
});

test("private apps need the right Access email", async () => {
  assert.strictEqual((await fetch(`${base}/priv/`)).status, 403);
  assert.strictEqual((await fetch(`${base}/priv/`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } })).status, 403);
  assert.strictEqual((await fetch(`${base}/priv/`, { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } })).status, 200);
  const apps = await (await fetch(`${base}/_hub/apps`)).json();
  assert.deepStrictEqual(apps.map((a) => a.key), ["pub"], "no private apps and no Tech tile for the family");
  const alexApps = await (await fetch(`${base}/_hub/apps`, ALEX)).json();
  // the Taxes tile shows October to April only (test/taxes.test.js covers it), so it is left out here
  assert.deepStrictEqual(alexApps.map((a) => a.key).filter((k) => k !== "taxes"), ["pub", "priv", "adult", "tech", "media"]);
});

test("adults apps (Ledger) are for Alex and Sam only: kids and anonymous get 403, no tile, no Today items", async () => {
  const SAM = { headers: { "Cf-Access-Authenticated-User-Email": "sam@example.com" } };
  const KID = { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } };
  assert.strictEqual((await fetch(`${base}/adult/`)).status, 403);
  assert.strictEqual((await fetch(`${base}/adult/`, KID)).status, 403);
  assert.strictEqual((await fetch(`${base}/adult/`, SAM)).status, 200);
  assert.strictEqual((await fetch(`${base}/adult/`, ALEX)).status, 200);
  assert.strictEqual((await fetch(`${base}/priv/`, SAM)).status, 403, "Alex-only apps stay Alex-only for Sam");
  assert.deepStrictEqual((await (await fetch(`${base}/_hub/apps`, SAM)).json()).map((a) => a.key).filter((k) => k !== "taxes"), ["pub", "adult"], "Sam: no Alex-only apps, no Tech");
  assert.deepStrictEqual((await (await fetch(`${base}/_hub/apps`, KID)).json()).map((a) => a.key), ["pub"]);
  const me = await (await fetch(`${base}/_hub/me`, SAM)).json();
  assert.deepStrictEqual([me.private, me.adults], [false, true]);
  const kidToday = await (await fetch(`${base}/_hub/today`, KID)).json();
  assert.ok(![...kidToday.overdue, ...kidToday.today, ...kidToday.week].some((i) => i.app === "adult"), "kids get no adults' Today items");
  const marToday = await (await fetch(`${base}/_hub/today`, SAM)).json();
  assert.ok(marToday.overdue.some((i) => i.id === "adult-late"), "Sam does");
  assert.ok(!("brief" in marToday) && !("brief" in kidToday), "the Morning brief is Alex only");
  const alexToday = await (await fetch(`${base}/_hub/today`, ALEX)).json();
  assert.ok(alexToday.brief && alexToday.brief.lines.length && /^(Good |Up late)/.test(alexToday.brief.greeting), "Alex gets it");
});

test("text assets are never cacheable by Cloudflare/browsers; versioned and binary ones are left alone", async () => {
  const js = await fetch(`${base}/pub/app.js`);
  assert.strictEqual(js.headers.get("cache-control"), "private, no-cache");
  assert.strictEqual(js.headers.get("expires"), null);
  assert.strictEqual((await fetch(`${base}/pub/v.js`)).headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.strictEqual((await fetch(`${base}/pub/i.png`)).headers.get("cache-control"), null);
  assert.strictEqual((await fetch(`${base}/_shared/nav.js`)).headers.get("cache-control"), "private, no-cache");
  assert.strictEqual((await fetch(`${base}/sw.js`)).headers.get("cache-control"), "private, no-cache");
});

test("health: 503 until the collector has written, then the snapshot (BOM-tolerant) and a home tile", async () => {
  if (fs.existsSync(HEALTH)) fs.unlinkSync(HEALTH);
  assert.strictEqual((await fetch(`${base}/_hub/health`, ALEX)).status, 503);
  const snap = { at: new Date().toISOString(), ok: false, counts: { ok: 3, warn: 1, bad: 1 },
    groups: [{ name: "Backups", items: [{ name: "Ledger snapshot", status: "bad", detail: "no backup file found" }] }],
    expiries: [{ name: "Old", date: "2020-01-01", days: -5 }, { name: "Strava trial ends", date: "2026-11-05", days: 6, status: "bad" }] };
  fs.writeFileSync(HEALTH, "﻿" + JSON.stringify(snap));     // PowerShell 5.1 writes a BOM
  const h = await (await fetch(`${base}/_hub/health`, ALEX)).json();
  assert.strictEqual(h.stale, false);
  assert.strictEqual(h.counts.bad, 1);
  const tile = (await (await fetch(`${base}/_hub/apps`, ALEX)).json()).find((a) => a.key === "tech");
  assert.deepStrictEqual(tile.stats[0], [1, "problems", "bad"]);
  assert.deepStrictEqual(tile.stats[2], [6, "days to next date", "bad"]);
  assert.match(tile.note, /Ledger snapshot/);
  assert.deepStrictEqual((await (await fetch(`${base}/_hub/me`, ALEX)).json()).tech, { bad: 1, warn: 1, stale: false }, "the Tech button's counts");
  fs.writeFileSync(HEALTH, JSON.stringify({ ...snap, at: new Date(Date.now() - 60 * 60000).toISOString() }));
  assert.strictEqual((await (await fetch(`${base}/_hub/health`, ALEX)).json()).stale, true);
  assert.strictEqual((await (await fetch(`${base}/_hub/me`, ALEX)).json()).tech.stale, true);
  const page = await fetch(`${base}/tech/`, ALEX);
  assert.strictEqual(page.status, 200);
  const KID = { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } };
  assert.ok(!("tech" in (await (await fetch(`${base}/_hub/me`, KID)).json())), "nobody else gets the Tech counts");
  for (const u of ["/tech/", "/tech/index.html", "/_hub/health"]) {
    assert.strictEqual((await fetch(`${base}${u}`, KID)).status, 403, `${u} is Alex-only`);
    assert.strictEqual((await fetch(`${base}${u}`)).status, 403, `${u} needs an Access email`);
  }
  assert.match(await page.text(), /_hub\/health/);
  assert.strictEqual((await fetch(`${base}/tech`, { redirect: "manual" })).headers.get("location"), "/tech/");
  assert.strictEqual((await fetch(`${base}/health/`, { redirect: "manual" })).headers.get("location"), "/tech/");
});

test("today: merges apps into overdue / today / week, rewrites paths, hides private apps", async () => {
  const kid = await (await fetch(`${base}/_hub/today`, { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } })).json();
  for (const g of ["overdue", "today", "week"]) assert.ok(!kid[g].some((i) => i.app === "tech"), "Tech items are Alex-only");
  assert.deepStrictEqual(kid.overdue.map((i) => i.id), ["pub-late"]);
  assert.deepStrictEqual(kid.today.map((i) => i.id), ["pub-now"]);
  assert.deepStrictEqual(kid.week.map((i) => i.id), ["pub-who", "pub-soon"], "far-off items dropped, private app hidden");
  assert.strictEqual(kid.week[0].title, "kid@example.com", "viewer's Access email is forwarded");
  const late = kid.overdue[0];
  assert.strictEqual(late.link, "/pub/#x");
  assert.strictEqual(late.actions[0].path, "/pub/api/t/1/done");
  assert.strictEqual(late.actions[0].undo.path, "/pub/api/c/{id}");
  assert.strictEqual(kid.today[0].link, "/other/");
  const alex = await (await fetch(`${base}/_hub/today`, { headers: { "Cf-Access-Authenticated-User-Email": "alex@example.com" } })).json();
  assert.ok(alex.overdue.some((i) => i.id === "priv-late"));
  assert.ok(alex.today.some((i) => i.app === "tech"), "Alex still sees the Tech problems");
});


test("Ask box: forwards the question with the hub token and the viewer's own email, nothing more", async () => {
  const KID = { "Cf-Access-Authenticated-User-Email": "kid@example.com" };
  const post = (headers, body, extra = {}) => fetch(`${base}/_hub/ask`, { method: "POST", headers: { "content-type": "application/json", ...headers, ...extra }, body: JSON.stringify(body) });
  askSeen.length = 0;
  const r = await post(KID, { question: "What is overdue?" });
  assert.strictEqual(r.status, 202);
  assert.strictEqual((await r.json()).id, "0123456789abcdef");
  assert.deepStrictEqual(askSeen[0], { method: "POST", url: "/api/ask", token: "the-hub-token", viewer: "kid@example.com", body: { question: "What is overdue?" } });
  // a viewer cannot name someone else: the email comes from Access, a spoofed body field is ignored
  await post(KID, { question: "hi there", viewer: "alex@example.com", email: "alex@example.com" });
  assert.strictEqual(askSeen.at(-1).viewer, "kid@example.com");
  assert.deepStrictEqual(Object.keys(askSeen.at(-1).body), ["question"]);
  // answer + quota
  const a = await (await fetch(`${base}/_hub/ask/0123456789abcdef`, { headers: KID })).json();
  assert.strictEqual(a.answer, "Two things are overdue.");
  assert.strictEqual((await (await fetch(`${base}/_hub/ask/quota`, { headers: KID })).json()).left, 4);
  assert.strictEqual(askSeen.at(-1).url, "/api/ask-quota");
});

test("Ask box: no login, a bad id, a non-JSON post or another site's page are all refused before reaching the assistant", async () => {
  askSeen.length = 0;
  assert.strictEqual((await fetch(`${base}/_hub/ask/quota`)).status, 401);
  assert.strictEqual((await fetch(`${base}/_hub/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  const KID = { "Cf-Access-Authenticated-User-Email": "kid@example.com" };
  assert.strictEqual((await fetch(`${base}/_hub/ask/not-an-id`, { headers: KID })).status, 400);
  assert.strictEqual((await fetch(`${base}/_hub/ask/..%2F..%2Fapi%2Ftools`, { headers: KID })).status, 400);
  const form = await fetch(`${base}/_hub/ask`, { method: "POST", headers: { ...KID, "content-type": "application/x-www-form-urlencoded" }, body: "question=hello+there" });
  assert.strictEqual(form.status, 202, "forwarded, but with an empty question (the assistant rejects it)");
  assert.strictEqual(askSeen.at(-1).body.question, undefined);
  const cross = await fetch(`${base}/_hub/ask`, { method: "POST", headers: { ...KID, "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ question: "hello there" }) });
  assert.strictEqual(cross.status, 403);
  assert.strictEqual(askSeen.filter((x) => x.body && x.body.question === "hello there").length, 0);
});

test("Ask box: with no token file the hub says the assistant is not set up (the token is read on every request)", async () => {
  const KID = { "Cf-Access-Authenticated-User-Email": "kid@example.com" };
  const saved = fs.readFileSync(ASK_TOKEN);
  fs.unlinkSync(ASK_TOKEN);
  const r = await fetch(`${base}/_hub/ask/quota`, { headers: KID });
  assert.strictEqual(r.status, 503);
  assert.match((await r.json()).error, /not set up/);
  fs.writeFileSync(ASK_TOKEN, saved);
});

test("media: Alex-only page and snapshot, 503 until written, stale flag, home tile", async () => {
  const KID = { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } };
  if (fs.existsSync(MEDIA)) fs.unlinkSync(MEDIA);
  assert.strictEqual((await fetch(`${base}/_hub/media`, ALEX)).status, 503);
  const snap = { at: new Date().toISOString(), sources: { pool: { ok: true }, plex: { ok: false, error: "x" } },
    pool: { size: 28e12, free: 12.6e12, used: 15.4e12, pct: 54.8, drives: [] },
    forecast: { basis: "measured", provisional: false, daysLeft: 18, fullDate: "2026-11-07", severity: "bad" },
    radarr: { queue: { stuck: 1 } }, sonarr: { queue: { stuck: 0 } } };
  fs.writeFileSync(MEDIA, JSON.stringify(snap));
  const m = await (await fetch(`${base}/_hub/media`, ALEX)).json();
  assert.strictEqual(m.stale, false);
  const tile = (await (await fetch(`${base}/_hub/apps`, ALEX)).json()).find((a) => a.key === "media");
  assert.deepStrictEqual(tile.stats, [["12.6 TB", "free", "bad"], [18, "days to full", "bad"], [1, "stuck", "warn"]]);
  assert.match(tile.note, /Can't read: plex/);
  fs.writeFileSync(MEDIA, JSON.stringify({ ...snap, at: new Date(Date.now() - 60 * 60000).toISOString() }));
  assert.strictEqual((await (await fetch(`${base}/_hub/media`, ALEX)).json()).stale, true);
  assert.strictEqual((await fetch(`${base}/media/`, ALEX)).status, 200);
  assert.strictEqual((await (await fetch(`${base}/_hub/media`, ALEX)).json()).audit, null, "no audit file yet is fine");
  fs.writeFileSync(AUDIT, JSON.stringify({ at: new Date().toISOString(), issues: {}, probe: { files: 3 } }));
  let au = (await (await fetch(`${base}/_hub/media`, ALEX)).json()).audit;
  assert.strictEqual(au.stale, false);
  fs.writeFileSync(AUDIT, JSON.stringify({ at: new Date(Date.now() - 40 * 3600000).toISOString(), issues: {}, probe: {} }));
  au = (await (await fetch(`${base}/_hub/media`, ALEX)).json()).audit;
  assert.strictEqual(au.stale, true);
  fs.writeFileSync(MANIFEST, JSON.stringify({ at: new Date().toISOString(), drives: [{ disk: 2, missing: false }], missing: [] }));
  const mf = (await (await fetch(`${base}/_hub/media`, ALEX)).json()).manifest;
  assert.strictEqual(mf.stale, false);
  assert.strictEqual(mf.drives[0].disk, 2);
  for (const u of ["/media/", "/media/index.html", "/_hub/media"]) assert.strictEqual((await fetch(`${base}${u}`, KID)).status, 403, `${u} is Alex-only`);
  assert.ok(!(await (await fetch(`${base}/_hub/apps`, KID)).json()).some((a) => a.key === "media"));
});

test("media on Today: a yellow pool forecast shows for Alex only, once; green or stale shows nothing", async () => {
  const KID = { headers: { "Cf-Access-Authenticated-User-Email": "kid@example.com" } };
  const write = (o) => fs.writeFileSync(MEDIA, JSON.stringify({ at: new Date().toISOString(), sources: {}, pool: { free: 5e12 }, ...o }));
  const has = async (who) => { const t = await (await fetch(`${base}/_hub/today`, who)).json(); return [...t.overdue, ...t.today, ...t.week].filter((i) => i.app === "media"); };
  write({ forecast: { daysLeft: 45, gbPerDay: 110, provisional: true, severity: "warn" } });
  const alex = await has(ALEX);
  assert.strictEqual(alex.length, 1);
  assert.match(alex[0].title, /about 45 days from full/);
  assert.strictEqual(alex[0].link, "/media/");
  assert.strictEqual((await has(KID)).length, 0, "Alex only");
  write({ forecast: { daysLeft: 15, severity: "bad" } });
  assert.strictEqual((await has(ALEX)).length, 0, "bad is the Tech page's own row");
  write({ forecast: { daysLeft: 300, severity: "ok" } });
  assert.strictEqual((await has(ALEX)).length, 0);
});

test("HB2-2 manifest: shortcuts, categories, lang and a real maskable icon that exists", () => {
  const fs = require("fs"), path = require("path");
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "public", "manifest.webmanifest"), "utf8"));
  assert.ok(m.shortcuts.length >= 4 && m.shortcuts.every((s) => s.name && s.url.startsWith("/")));
  assert.ok(m.categories.length && m.lang);
  const mask = m.icons.find((i) => i.purpose === "maskable");
  assert.notStrictEqual(mask.src, "/icon-512.png");
  assert.ok(fs.existsSync(path.join(__dirname, "..", "public", mask.src)));
});

test("HB2-10 tech-help.json: valid patterns, each entry has a fix, and the known warning rows each get one", () => {
  const fs = require("fs"), path = require("path");
  const help = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "public", "tech", "tech-help.json"), "utf8"));
  for (const h of help) { assert.ok(h.fix && (h.name || h.detail)); for (const k of ["name", "detail"]) if (h[k]) new RegExp(h[k], "i"); }
  const find = (i) => help.find((x) => (!x.name || new RegExp(x.name, "i").test(i.name)) && (!x.detail || new RegExp(x.detail, "i").test(i.detail || "")));
  for (const i of [{ name: "Grades report quality", detail: "x" }, { name: "Off-site copy (Google Drive)", detail: "x" }, { name: "Backup read-back check (weekly)", detail: "x" }, { name: "Tdarr", detail: "behind: running 3.06.00" }, { name: "Plex", detail: "down" }]) assert.ok(find(i), i.name);
  assert.ok(!find({ name: "Hub", detail: "up" }), "an OK row gets nothing");
  // I2-11: a Data freshness row gets the freshness hint, even when its name says "pool" (the disk hint must not win)
  for (const d of ["40 h old (limit 36 h)", "no data yet (limit 6 h)"]) assert.match(find({ name: "Media: Pool manifest (nightly)", detail: d }).fix, /^Data freshness/);
});
