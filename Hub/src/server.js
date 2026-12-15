/*
 * server.js - Family Apps hub (apps.family.example), 2026-10-08.
 *
 * One installable PWA. Every family app is reverse-proxied under /<key>/ with
 * the prefix stripped, so the apps themselves still serve from "/" and also
 * keep working on their old hostnames. For that to work an app's pages must
 * use RELATIVE URLs (api/x, not /api/x) - see C:\Apps\shared\STYLE.md.
 *
 * Listens on 127.0.0.1 only; reached through the family Cloudflare tunnel.
 *
 * Proxy rules that matter:
 *  - Set-Cookie Path=/ is rewritten to Path=/<key>/, so two apps that both
 *    call their cookie "session" cannot clobber each other on one origin.
 *  - Location: /x redirects are rewritten to /<key>/x.
 *  - Private apps (Ledger, Recomp) are refused here unless Cloudflare Access
 *    says the viewer is private in accesspeople.json. Access also gates those paths; this
 *    is the second lock, in case an Access app is ever misconfigured.
 */
const fs = require("fs");
const viewerSign = require("./viewersign");   // CR-8: signed viewer
const http = require("http");
const path = require("path");
const express = require("express");
const APPS = require("./apps");
const morningBrief = require("./brief");

const PORT = Number(process.env.PORT || 7800);
const HOST = process.env.HOST || "127.0.0.1";
const SHARED = process.env.SHARED_DIR || path.join(__dirname, "..", "..", "shared");
const { viewerFor, canSee } = require("./access");
const { calendar } = require("./calendar");
const { inbox } = require("./inbox");
const { createTaxes } = require("./taxes");
const { createChiefOfStaff } = require("./chiefofstaff");
const { whatsNew } = require("./whatsnew");
const { createPush } = require("./push");
const { createDoor } = require("./pushdoor");
const { createNotify } = require("./notify");
const { createRoutes, BY_KEY: ALERT_KINDS } = require("./alertroutes");
const { createEvents } = require("./events");
const P = require(process.env.PEOPLE_MODULE || path.join(__dirname, "..", "..", "access", "people"));
const hubSearch = require("./search");
const { tiles: tilePrefs, withDefault, cleanSpark } = require("./tiles");
const { usage } = require("./usage");
const { createFriction, deviceClass } = require("./friction");
const { isLanPath } = require("./lanpath");
const { hidden: hiddenItems } = require("./hidden");
const { dedupeAcrossApps } = require("./dedupe");
// Written every 5 min by C:\Apps\scripts\health-collect.ps1 (task HealthCheck, 2026-10-09).
const HEALTH_FILE = process.env.HEALTH_FILE || path.join(__dirname, "..", "data", "health.json");
const HEALTH_STALE_MIN = 15;
function viewer(req) {
  return viewerFor(req.get("Cf-Access-Authenticated-User-Email"));
}

const app = express();
app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });   // Express 5 leaves req.body undefined when nothing is parsed; 4 gave {}
app.disable("x-powered-by");

// Cloudflare's signed login token must match the email header (audit M2b). accessjwt.json says off | report | enforce;
// report only counts, in data\accessjwt-report.json (the Tech page reads it). Requests without Cf-Ray (LanPath, loopback) are exempt.
const accessJwt = require(path.join(__dirname, "..", "..", "access", "accessjwt"));
// Under node --test (NODE_TEST_CONTEXT) the counter goes to a temp folder, never the real data\ file.
const jwtReport = accessJwt.reporter(process.env.ACCESSJWT_REPORT || (process.env.NODE_TEST_CONTEXT
  ? path.join(require("os").tmpdir(), `hub-accessjwt-${process.pid}.json`) : path.join(__dirname, "..", "data", "accessjwt-report.json")), { app: "hub" });
app.use(accessJwt.middleware(jwtReport, { app: "hub" }));   // CR-28: the hub's own line in accessjwt.json "modes" (enforce since 2026-12-08)

app.get("/healthz", (req, res) => res.json({ ok: true }));
// The keys of every tile this viewer may be shown (apps they can open, plus the Tech and Media pages for Alex): what their arrangement may mention.
const knownTiles = (v) => new Set([...APPS.filter((a) => canSee(a, v)).map((a) => a.key), ...(v.private ? ["tech", "media"] : []), ...(v.adults && !v.extended ? ["taxes"] : [])]);
// The default order for someone who has not arranged the apps: Games, Picks, then A to Z (tiles.js, static since 2026-11-28).
const defaultTiles = (v) => { const known = knownTiles(v); return withDefault(tilePrefs.get(v.email, known), v, known); };
// Deals' Black Friday "Great" count for the Deals button (Alex only, 2026-11-14): asked of Deals' own /api/badge, cached 20 s, never waits more than 0.8 s.
const dealsBadge = { at: 0, n: 0, busy: null };
async function dealsGreat() {
  if (Date.now() - dealsBadge.at < 20000) return dealsBadge.n;
  const a = APPS.find((x) => x.key === "deals");
  if (!a) return 0;
  dealsBadge.busy = dealsBadge.busy || (async () => {
    try {
      const r = await fetch(a.target + "/api/badge", { signal: AbortSignal.timeout(800) });
      const j = await r.json();
      dealsBadge.n = Number.isInteger(j.great_unseen) && j.great_unseen > 0 ? j.great_unseen : 0;
    } catch { dealsBadge.n = 0; }
    dealsBadge.at = Date.now(); dealsBadge.busy = null;
  })();
  await dealsBadge.busy;
  return dealsBadge.n;
}
app.get("/_hub/me", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  // tech: Alex only, so the top bar's Tech button can turn red / amber when the Tech page has problems (2026-10-25)
  const h = v.private ? readHealth() : null;
  const tech = h ? { bad: h.counts.bad, warn: h.counts.warn, stale: h.stale } : undefined;
  const unread = v.email && v.name ? events.unread(v.email, { canSee: eventVisible(v) }) : 0;   // HB2-8: the badge on the Hub pill
  const great = v.private ? await dealsGreat() : 0;
  // extended family: the top bar shows only the apps they may open (nav.js has no extended column of its own; apps.js is the one list)
  const ext = v.extended ? { extended_apps: APPS.filter((a) => canSee(a, v)).map((a) => a.key) } : {};
  res.json({ ...v, ...ext, lan_path: isLanPath((k) => req.get(k)), tiles: defaultTiles(v), unread, ...(tech ? { tech } : {}), ...(great ? { deals: { great } } : {}) });     // the top bar (shared/nav.js) orders and hides pills from this
});
// This person's own order of the apps and the ones they hide. Same-origin JSON only, saved by Access email. Only changes what is shown.
app.get("/_hub/tiles", (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  res.json({ can_save: !!v.email, ...defaultTiles(v) });
});
app.put("/_hub/tiles", express.json({ limit: "4kb" }), (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  const v = viewer(req);
  const r = tilePrefs.set(v.email, req.body, knownTiles(v));
  res.status(r.status || 200).json(r.error ? { error: r.error } : r);
});

// The HQ PC health snapshot (the Tech page, /tech/, draws it). Stale = the collector has stopped running.
function readHealth() {
  try {
    const h = JSON.parse(fs.readFileSync(HEALTH_FILE, "utf8").replace(/^﻿/, "")); // PowerShell 5.1 writes a BOM
    h.age_min = Math.round((Date.now() - Date.parse(h.at)) / 60000);
    h.stale = !(h.age_min <= HEALTH_STALE_MIN);
    return h;
  } catch {
    return null;
  }
}
// The Tech page and everything it reads are Alex-only (user, 2026-10-18), like a private app.
function techOnly(req, res, next) {
  if (viewer(req).private) return next();
  res.status(403).type("text/plain").send("Tech is private.");
}
app.get("/_hub/health", techOnly, (req, res) => {
  res.set("Cache-Control", "no-store");
  const h = readHealth();
  if (!h) return res.status(503).json({ error: "No health snapshot yet (scheduled task HealthCheck)." });
  res.json(h);
});
// "Is it me?" step 1 (2026-12-12): every Tech problem of the last 14 days next to what changed in the 24 h before it, with a likely cause
// (src/timeline.js). The problem log is written by health-collect.ps1 through src/problemlog.js. Alex only, like the rest of Tech.
const problemLog = require("./problemlog");
const timeline = require("./timeline");
const PROBLEM_LOG_FILE = process.env.PROBLEM_LOG_FILE || path.join(path.dirname(HEALTH_FILE), "problem-log.json");
app.locals.timelineSources = timeline.makeSources({ dataDir: path.dirname(HEALTH_FILE) });   // tests replace it
app.get("/_hub/timeline", techOnly, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now(), days = 14;
  const log = problemLog.read(PROBLEM_LOG_FILE);
  const { events, status } = await app.locals.timelineSources(now - (days + 1) * 86400e3, now);
  events.push(...timeline.windowsEvents(log.machine));
  status.windows = `${log.machine.updates.length} update install(s), ${log.machine.boots.length} boot(s) in 60 days`;
  res.json({ days, last_run: log.last_run, problems: timeline.build({ problems: problemLog.list(log), events, days, now }), sources: status, causes: timeline.CAUSES });
});
// "Is it me?" step 2 (2026-12-12): change failure rate per month (src/failrate.js), shown on the Timeline page.
const failrate = require("./failrate");
app.locals.failrateSource = failrate.makeSource();   // tests replace it
app.get("/_hub/failure-rate", techOnly, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now();
  const { changes, reflog, current, status } = await app.locals.failrateSource(now);
  const problems = problemLog.list(problemLog.read(PROBLEM_LOG_FILE));
  res.json({ ...failrate.summarize({ changes, reflog, current, problems, now }), sources: status });
});
// "Every app's electric bill" (2026-12-13): cents a month per service from the 10-minute samples (src/powerbill.js). Alex only.
const powerbill = require("./powerbill");
const POWER_DIR = process.env.POWER_DIR || path.join(path.dirname(HEALTH_FILE), "power");
app.locals.energyRate = () => powerbill.energyRate();   // tests replace it
app.get("/_hub/power-bill", techOnly, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const now = Date.now();
  const months = powerbill.recentMonths(now, 6);
  const samples = powerbill.readSamples(POWER_DIR, months);
  const settings = powerbill.readSettings(path.join(path.dirname(HEALTH_FILE), "power-settings.json"));
  const centsPerKwh = await app.locals.energyRate();
  const out = months.map((m) => powerbill.rollup(samples, { month: m, centsPerKwh, settings })).filter((m) => m.samples > 0);
  res.json({ months: out, thisMonth: months[0], note: "Estimated from CPU load unless a power-measuring plug is set; the share of each service is its share of the CPU time used." });
});
app.get("/tech", (req, res, next) => (req.originalUrl.split("?")[0] === "/tech" ? res.redirect(302, "/tech/") : next())); // not strict: also sees /tech/
app.get(["/health", "/health/"], (req, res) => res.redirect(302, "/tech/"));   // its first name (2026-10-09)
app.get("/_hub/proxy-stats", techOnly, (req, res) => { res.set("Cache-Control", "no-store"); res.json(proxyStats); });   // HB2-9
app.use("/tech", techOnly); // the page itself (served by the static handler at the end)
// The Overnight page (2026-12-14, /tech/overnight/): the runner's state and the queue, read fresh from docs\ and logs\overnight\ (src/overnight.js).
const overnight = require("./overnight");
app.get("/_hub/overnight", techOnly, (req, res) => {
  res.set("Cache-Control", "no-store");
  const r = overnight.report();
  res.status(r.error ? 503 : 200).json(r);
});

// The Media page (2026-10-20, roadmap B.2): same shape as Tech. Written every 5 min by C:\Apps\Media (task MediaCollect), Alex only.
const MEDIA_FILE = process.env.MEDIA_FILE || path.join(__dirname, "..", "data", "media.json");
const MEDIA_AUDIT_FILE = process.env.MEDIA_AUDIT_FILE || path.join(__dirname, "..", "data", "media-audit.json");
function readAudit() {   // the nightly library audit (task LibraryAudit); optional
  try {
    const a = JSON.parse(fs.readFileSync(MEDIA_AUDIT_FILE, "utf8"));
    a.age_hours = Math.round((Date.now() - Date.parse(a.at)) / 3600000);
    a.stale = !(a.age_hours <= 36);
    return a;
  } catch {
    return null;
  }
}
const MEDIA_MANIFEST_FILE = process.env.MEDIA_MANIFEST_FILE || path.join(__dirname, "..", "data", "media-manifest.json");
function readManifest() {   // which files are on which pool drive (task PoolManifest); optional
  try {
    const a = JSON.parse(fs.readFileSync(MEDIA_MANIFEST_FILE, "utf8"));
    a.age_hours = Math.round((Date.now() - Date.parse(a.at)) / 3600000);
    a.stale = !(a.age_hours <= 36);
    return a;
  } catch {
    return null;
  }
}
function readMedia() {
  try {
    const m = JSON.parse(fs.readFileSync(MEDIA_FILE, "utf8").replace(/^﻿/, ""));
    m.age_min = Math.round((Date.now() - Date.parse(m.at)) / 60000);
    m.stale = !(m.age_min <= HEALTH_STALE_MIN);
    m.audit = readAudit();
    m.manifest = readManifest();
    return m;
  } catch {
    return null;
  }
}
app.get("/_hub/media", techOnly, (req, res) => {
  res.set("Cache-Control", "no-store");
  const m = readMedia();
  if (!m) return res.status(503).json({ error: "No media snapshot yet (scheduled task MediaCollect)." });
  res.json(m);
});
app.get("/media", (req, res, next) => (req.originalUrl.split("?")[0] === "/media" ? res.redirect(302, "/media/") : next()));
app.use("/media", techOnly);

function mediaTile() {
  const base = { key: "media", name: "Media", blurb: "Movies and shows: pool space and when it fills, downloads, requests, what is leaving.", private: true };
  const m = readMedia();
  if (!m) return { ...base, error: "No media snapshot yet." };
  const f = m.forecast || {};
  const TB = 1e12;
  const stuck = ((m.radarr && m.radarr.queue.stuck) || 0) + ((m.sonarr && m.sonarr.queue.stuck) || 0);
  const down = Object.entries(m.sources || {}).filter(([, s]) => !s.ok).map(([n]) => n);
  return {
    ...base,
    stats: [[m.pool ? `${(m.pool.free / TB).toFixed(1)} TB` : "—", "free", f.severity === "bad" ? "bad" : f.severity === "warn" ? "warn" : ""],
      [f.daysLeft == null ? "—" : f.daysLeft, "days to full", f.severity === "bad" ? "bad" : f.severity === "warn" ? "warn" : ""],
      [stuck, "stuck", stuck ? "warn" : "good"]],
    note: m.stale ? `Snapshot is ${m.age_min} min old: the MediaCollect task may have stopped.` : down.length ? `Can't read: ${down.join(", ")}.` : f.fullDate ? `Pool full around ${f.fullDate}${f.provisional ? " (rough, still measuring)" : ""}.` : "Pool is not growing.",
  };
}

// The tax list's tile (Alex + Sam), October to April only: the months forms are gathered. src/taxes.js.
const taxesSeason = (d) => { const m = Number(d.slice(5, 7)); return m >= 10 || m <= 4; };
function taxesTile() {
  const t = taxes.list(), arrived = t.total - t.left;
  return { key: "taxes", name: "Taxes", blurb: `Tax forms for the ${t.year} return: what has arrived, what we are still waiting for.`, adults: true,
    stats: [[arrived, "arrived", t.total && !t.left ? "good" : ""], [t.left, "waiting", ""]],
    note: t.total && !t.left ? "Every form is in." : t.scan.last_ok_at ? `Last checked ${t.scan.last_ok_at.slice(0, 10)}.` : "Checked every Monday from January 1." };
}

function healthTile() {
  const base = { key: "tech", name: "Tech", blurb: "Is everything on the HQ PC OK? Services, backups, disks, dates coming up.", private: true };
  const h = readHealth();
  if (!h) return { ...base, error: "No health snapshot yet." };
  const next = (h.expiries || []).find((e) => e.days >= 0);
  const bad = (h.groups || []).flatMap((g) => g.items.filter((i) => i.status === "bad").map((i) => i.name));
  return {
    ...base,
    stats: [[h.counts.bad, "problems", h.counts.bad ? "bad" : "good"], [h.counts.warn, "warnings", h.counts.warn ? "warn" : ""],
      [next ? next.days : "—", "days to next date", next && next.days <= 7 ? "bad" : next && next.days <= 30 ? "warn" : ""]],
    note: h.stale ? `Snapshot is ${h.age_min} min old: the HealthCheck task may have stopped.` : bad.length ? `Problem: ${bad.join(", ")}` : next ? `All OK. Next: ${next.name} (${next.date}).` : "All OK.",
  };
}

// Home-page tiles: app list + whatever cheap summary each app offers.
app.get("/_hub/apps", async (req, res) => {
  const v = viewer(req);
  const list = APPS.filter((a) => canSee(a, v));
  const out = await Promise.all(list.map(async (a) => {
    const base = { key: a.key, name: a.name, blurb: a.blurb, private: a.private, adults: !!a.adults };
    if (!a.summary) return base;
    try {
      const r = await fetch(a.target + a.summary.path, { signal: AbortSignal.timeout(2500) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = await r.json();
      const spark = cleanSpark(body && body.spark);   // HB-8: optional trend line, validated here so a bad app cannot put anything odd on the page
      return { ...base, ...a.summary.read(body), ...(spark ? { spark } : {}) };
    } catch (e) {
      return { ...base, error: `Not responding (${e.name === "TimeoutError" ? "timeout" : e.message})` };
    }
  }));
  if (v.private) { out.push(healthTile()); out.push(mediaTile()); }
  if (v.adults && !v.extended && taxesSeason(new Date().toISOString().slice(0, 10))) out.push(taxesTile());
  res.set("Cache-Control", "no-store");
  res.json(out);
});

// "Our next adventure" card under the greeting (2026-12-09): Trips' /api/next, for people who may see Trips (the household, kids too;
// never the extended family or a signed-out visitor). Only typed fields pass; the cover URL is the trip's own cover route under /trips/.
app.get("/_hub/adventure", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  const trips = APPS.find((a) => a.key === "trips");
  if (!trips || v.extended || !(v.name || v.private) || !canSee(trips, v)) return res.json({ trip: null });
  try {
    const r = await fetch(trips.target + "/api/next", { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    res.json({ trip: adventureCard((await r.json()).trip) });
  } catch { res.json({ trip: null }); }
});
function adventureCard(t) {
  if (!t || !Number.isInteger(t.id) || typeof t.name !== "string") return null;
  const day = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? String(s) : null);
  const n = (x) => (Number.isInteger(x) && x >= 0 && x < 100000 ? x : null);
  const url = t.cover && typeof t.cover.url === "string" && new RegExp(`^api/trips/${t.id}/cover(\\?v=[A-Za-z0-9]{1,20})?$`).test(t.cover.url) ? `/trips/${t.cover.url}` : null;
  const on = t.on_trip && n(t.on_trip.day) && n(t.on_trip.of) ? { day: t.on_trip.day, of: t.on_trip.of } : null;
  return { id: t.id, name: t.name.slice(0, 120), destination: typeof t.destination === "string" ? t.destination.slice(0, 160) : null,
    start_on: day(t.start_on), end_on: day(t.end_on), days_to: n(t.days_to), on_trip: on, cover: url, link: `/trips/#trip/${t.id}`,
    // a ski trip within 7 days: one plain line of the mountain forecast (2026-12-09)
    mountain: typeof t.mountain === "string" && t.mountain.trim() ? t.mountain.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 120) : null };
}

// ---------------------------------------------------------------- The house critter, step 1 (src/critter.js, 2026-12-13)
// /_hub/critter: its look for the front page's corner. Household only (never the extended family or a signed-out visitor), because
// "asleep" says the house is empty. Away = Trips' current trip has every Trips person on it (/api/next `everyone`); asleep = Energy's
// newest days look like nobody is home (/api/away `now`). Both read over loopback, kept 10 minutes; a source that is down counts as "no".
let critterCtx = { at: 0, ctx: { trip: null, empty: false } };
async function critterContext() {
  if (Date.now() - critterCtx.at < 10 * 60e3) return critterCtx.ctx;
  const get = async (key, p) => {
    const a = APPS.find((x) => x.key === key);
    if (!a) return null;
    try { const r = await fetch(a.target + p, { signal: AbortSignal.timeout(4000) }); return r.ok ? await r.json() : null; } catch { return null; }
  };
  const [next, away] = await Promise.all([get("trips", "/api/next"), get("energy", "/api/away?now=1")]);
  const t = next && next.trip;
  const ctx = {
    trip: t && t.everyone === true ? { everyone: true, on: !!t.on_trip, place: typeof t.destination === "string" && t.destination.trim() ? t.destination : t.name } : null,
    empty: !!(away && away.now && typeof away.now.from === "string"),
  };
  critterCtx = { at: Date.now(), ctx };
  return ctx;
}
const critterReset = () => { critterCtx = { at: 0, ctx: { trip: null, empty: false } }; };   // tests
const critterViewer = (v) => !v.extended && !!(v.name || v.private);
app.get("/_hub/critter", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!critterViewer(v)) return res.json({ critter: null });
  critter.touch();
  const look = critter.look(await critterContext());
  const today = isoToday(), y = Number(today.slice(0, 4));
  const yv = critter.year(y, today);
  res.json({ critter: { mood: look.mood, sprint: look.sprint, stage: look.stage, trait: look.trait, postcard: look.postcard, year: yv.show ? { y, link: `/critter/?y=${y}` } : null } });
});
// The wall kiosk (step 2, 2026-12-14): the Dashboard service asks over loopback, so no sign-in; a direct local caller only (no Cf-Ray, no
// forwarding header, loopback socket). Same look as the home page, no year link; nothing about a person.
app.get("/_hub/critter/wall", async (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!localDirect(req)) return res.status(403).json({ error: "Local only." });
  critter.touch();
  const look = critter.look(await critterContext());
  res.json({ critter: { mood: look.mood, sprint: look.sprint, stage: look.stage, trait: look.trait, postcard: look.postcard } });
});
// The "what I grew into this year" view (public/critter/). ?y= any year from 2026 to this one; `show` says whether the home page offers it.
app.get("/_hub/critter/year", (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!critterViewer(v)) return res.status(401).json({ error: "Sign in first." });
  const today = isoToday(), max = Number(today.slice(0, 4));
  const y = req.query.y === undefined ? max : Number(req.query.y);
  if (!Number.isInteger(y) || y < 2026 || y > max) return res.status(400).json({ error: "y must be a year like 2026" });
  res.json(critter.year(y, today));
});

// ---------------------------------------------------------------- "Your 2026": a year in review (src/year.js, 2026-12-10)
// /_hub/year?y=YYYY builds the viewer's stack from every app with `year` in apps.js (never money apps); /_hub/year/card says whether
// the home page shows the card today (Dec 26 - Jan 31). The page is public/year/. The Dec 26 push: yearPushTick below.
const yearReview = require("./year");
app.get("/_hub/year/card", (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  const y = v.name ? yearReview.cardYear(isoToday()) : null;
  res.json({ year: y, link: y ? `/year/?y=${y}` : null });
});
app.get("/_hub/year", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!v.email || !v.name) return res.status(401).json({ error: "Sign in first." });
  const now = isoToday(), max = Number(now.slice(0, 4));
  const y = req.query.y === undefined ? yearReview.defaultYear(now) : Number(req.query.y);
  if (!Number.isInteger(y) || y < 2020 || y > max) return res.status(400).json({ error: "y must be a year like 2026" });
  res.json(await yearReview.assemble(y, v, { apps: APPS, canSee, headers: (email) => viewerSign.headers(email) }));
});
const YEAR_PUSH_FILE = () => path.join(pushes.dataDir, "year-push.json");
// Checked every 10 minutes by the running service (not in tests): one normal push to everyone, through notify (quiet hours apply).
async function yearPushTick(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  let sent = {};
  try { sent = JSON.parse(fs.readFileSync(YEAR_PUSH_FILE(), "utf8")); } catch { /* none yet */ }
  const y = yearReview.pushDue({ date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }, sent);
  if (!y) return null;
  const to = [...P.people().map((x) => x.email), ...(P.extended ? P.extended().map((x) => x.email) : [])].filter(Boolean);
  sent[y] = now.toISOString();
  fs.writeFileSync(YEAR_PUSH_FILE(), JSON.stringify(sent, null, 2));   // written first: a crash mid-send never pushes twice
  const r = await notify.send({ to, title: `Your ${y} is ready`, body: "A look back at your year in the family apps. Tap to open it.",
    link: `/year/?y=${y}`, tag: `year-${y}`, urgency: "normal", app: "hub", source: "year" });
  return { year: y, to: to.length, result: r };
}

// ---------------------------------------------------------------- The time capsule (src/capsule.js, 2026-12-11; page public/capsule/)
// Letters sealed with drand tlock until each kid's 18th birthday; data\capsule.json holds ciphertext only. Pushes: capsule.pushTick below.
const capsule = require("./capsule").createCapsule({ people: P,
  assemble: (y, v) => yearReview.assemble(y, v, { apps: APPS, canSee, headers: (email) => viewerSign.headers(email) }) });
capsule.mount(app, viewer);

// ---------------------------------------------------------------- Today (2026-10-16, roadmap P.2)
//
// One list across every app, in date order: Overdue, Today, This week (7 days). Each app with a
// `today` path in apps.js returns its own items; the Tech page's problems and dates come from
// health.json. Links and check-off calls are rewritten from app-relative to hub paths, and the
// page sends check-offs through the proxy, so each app's own login (Recomp's PIN) still applies.
const TZ = "America/Chicago";
const WEEK_DAYS = 7;
const isoToday = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(now);
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
// URL() would percent-encode the "{id}" placeholder in undo paths; put it back.
const hubPath = (key, rel) => { const u = new URL(rel || "", `http://hub/${key}/`); return u.pathname.replace(/%7Bid%7D/gi, "{id}") + u.hash; };

function techToday(today) {
  const h = readHealth();
  if (!h) return [];
  const base = { app: "tech", app_name: "Tech", link: "/tech/" };
  const out = [];
  if (h.stale) out.push({ ...base, id: "tech-stale", title: "Tech page is out of date", detail: `Snapshot is ${h.age_min} min old: the HealthCheck task may have stopped.`, due: today, tone: "bad" });
  for (const g of h.groups || []) for (const i of g.items) {
    if (i.status === "bad") out.push({ ...base, id: `tech-${g.name}-${i.name}`, title: i.name, detail: i.detail, due: today, tone: "bad" });
  }
  for (const e of h.expiries || []) {
    if (e.days >= -WEEK_DAYS && e.days <= WEEK_DAYS) out.push({ ...base, id: `tech-date-${e.name}`, title: e.name, detail: e.note, due: e.date, tone: e.days <= 3 ? "bad" : "warn" });
  }
  return out;
}

// Media (2026-10-20, roadmap B.2 phase M4): the pool is under 60 days from full. At under 21 days the Tech page's own bad row
// ("Pool forecast") is already on Today, so this item covers only the yellow stretch in between. Alex only (see the caller).
function mediaToday(today) {
  const m = readMedia();
  const f = m && !m.stale && m.forecast;
  if (!f || f.severity !== "warn" || f.daysLeft == null) return [];
  return [{ app: "media", app_name: "Media", link: "/media/", id: "media-pool-filling", title: `Media pool is about ${f.daysLeft} days from full`,
    detail: `${(m.pool.free / 1e12).toFixed(1)} TB free, growing about ${Math.round(f.gbPerDay)} GB a day${f.provisional ? " (rough estimate)" : ""}. Time to plan more space or clear some.`, due: today, tone: "warn" }];
}

function groupToday(items, today) {
  const end = addDays(today, WEEK_DAYS);
  const kept = items.filter((i) => !i.due || i.due <= end);
  const rank = { bad: 0, warn: 1, "": 2, good: 3 };
  // Same day: urgent first, then by clock time (calendar events carry `at`, "HH:MM"; all-day and task items have none and come first).
  kept.sort((a, b) => (a.due || today).localeCompare(b.due || today) || (rank[a.tone || ""] ?? 2) - (rank[b.tone || ""] ?? 2) || (a.at || "").localeCompare(b.at || "") || a.title.localeCompare(b.title));
  return {
    overdue: kept.filter((i) => i.due && i.due < today && !i.done),
    today: kept.filter((i) => !i.due || i.due === today || (i.due < today && i.done)),
    week: kept.filter((i) => i.due && i.due > today),
  };
}

// Every visible app's Today items for this person, with links and check-off paths rewritten to hub paths. `days` (7-62) asks apps that support it to look further ahead
// (the Agenda); an app that ignores it simply returns its usual week. An app that does not answer is listed in `errors`, never fatal.
async function appTodayItems(apps, email, errors, days = null) {
  return Promise.all(apps.map(async (a) => {
    try {
      const url = a.target + a.today + (days ? (a.today.includes("?") ? "&" : "?") + "days=" + days : "");
      const r = await fetch(url, { headers: viewerSign.headers(email), signal: AbortSignal.timeout(days ? 4000 : 2500) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return ((await r.json()).items || []).map((i) => ({
        ...i,
        id: `${a.key}-${i.id}`,
        app: a.key,
        app_name: a.name,
        link: hubPath(a.key, i.link),
        actions: i.actions && i.actions.map((x) => ({ ...x, path: hubPath(a.key, x.path), undo: x.undo && { ...x.undo, path: hubPath(a.key, x.undo.path) } })),
      }));
    } catch (e) {
      errors.push({ app: a.key, name: a.name, error: e.name === "TimeoutError" ? "timeout" : e.message });
      return [];
    }
  }));
}

app.get("/_hub/today", async (req, res) => {
  const v = viewer(req);
  const today = isoToday();
  const email = req.get("Cf-Access-Authenticated-User-Email");
  const apps = APPS.filter((a) => a.today && canSee(a, v));
  const errors = [];
  const lists = await appTodayItems(apps, email, errors);
  // The viewer's own Google calendars (roadmap C.1): a failure is listed like an unreachable app, never fatal.
  let events = [];
  try {
    const c = await calendar.items(v, today, addDays(today, WEEK_DAYS));
    events = c.items;
    errors.push(...c.errors);
  } catch (e) {
    errors.push({ app: "calendar", name: "Google Calendar", error: e.message });
  }
  // Suggestions from Alex's inbox (roadmap B.5): Alex only, since they come from his mail.
  const suggestions = v.private ? inbox.todayItems(today).map((i) => ({ ...i, app: "inbox" })) : [];
  res.set("Cache-Control", "no-store");
  // What this person has hidden for themselves (src/hidden.js) is dropped before grouping, so the brief never counts it either.
  const mine = hiddenItems.filter(email, dedupeAcrossApps([...lists.flat(), ...events, ...suggestions, ...(v.private ? [...techToday(today), ...mediaToday(today), ...sunday.todayItems(today), ...app.locals.dns.todayItems(today)] : [])]), today);
  const grouped = groupToday(mine.items, today);
  // The Morning brief (Alex only): a few rule-written lines over the same lists. Never fatal.
  let brief = null;
  if (v.private) { try { brief = morningBrief.build(grouped, { date: today, nowHHMM: new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()) }); } catch { brief = null; } }
  res.json({ date: today, ...grouped, ...(brief ? { brief } : {}), hidden: mine.hidden, muted: hiddenItems.list(email).muted.length, can_hide: !!email, errors });
});

// ---------------------------------------------------------------- Agenda (HB-6, 2026-11-04)
// The same sources as Today (every visible app's items plus this person's own Google calendars) laid out by DAY over a week or a month, as far as an
// app's `?days=` goes (To-do, House, Vehicles and Trips look ahead; the rest keep their usual week). Read-only, per viewer, nothing is hidden or
// counted as "handled"; Tech / Media / inbox items are not dated plans and stay on Today.
app.get("/_hub/agenda", async (req, res) => {
  const v = viewer(req);
  const today = isoToday();
  const email = req.get("Cf-Access-Authenticated-User-Email");
  const iso = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(String(x || "")) ? String(x) : null);
  const from = iso(req.query.from) || today;
  const days = Math.max(1, Math.min(62, Number(req.query.days) || 14));
  const to = addDays(from, days - 1);
  const apps = APPS.filter((a) => a.today && canSee(a, v));
  const errors = [];
  const lists = await appTodayItems(apps, email, errors, Math.max(7, Math.min(62, Math.ceil((Date.parse(to) - Date.parse(today)) / 864e5) + 1)));
  let events = [];
  try { const c = await calendar.items(v, from, to); events = c.items; errors.push(...c.errors); }
  catch (e) { errors.push({ app: "calendar", name: "Google Calendar", error: e.message }); }
  const all = dedupeAcrossApps([...lists.flat(), ...events]);
  const rank = { bad: 0, warn: 1, "": 2, good: 3 };
  const sorter = (a, b) => (a.at || "").localeCompare(b.at || "") || (rank[a.tone || ""] ?? 2) - (rank[b.tone || ""] ?? 2) || a.title.localeCompare(b.title);
  const slim = (i) => ({ id: i.id, title: i.title, detail: i.detail || "", due: i.due, at: i.at || null, tone: i.tone || "", app: i.app, app_name: i.app_name, link: i.link, done: !!i.done, color: i.color || null, external: !!i.external });
  const byDay = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) byDay.set(d, []);
  const overdue = [];
  for (const i of all) {
    if (!i.due) continue;
    if (byDay.has(i.due)) byDay.get(i.due).push(slim(i));
    else if (i.due < from && i.due < today && !i.done && from <= today) overdue.push(slim(i));
  }
  res.set("Cache-Control", "no-store");
  res.json({
    from, to, today, days: [...byDay].map(([date, items]) => ({ date, items: items.sort(sorter) })),
    overdue: overdue.sort((a, b) => a.due.localeCompare(b.due)), errors,
  });
});

// Hide / bring back a Today item for this person only. Same-origin JSON, keyed by the Access email (no email = nothing saved).
app.get("/_hub/today/hidden", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(hiddenItems.list(req.get("Cf-Access-Authenticated-User-Email")));   // { items, muted }
});
for (const [name, fn] of [["hide", hiddenItems.hide], ["unhide", hiddenItems.unhide], ["mute", hiddenItems.mute], ["unmute", hiddenItems.unmute]]) {
  app.post(`/_hub/today/${name}`, express.json({ limit: "2kb" }), (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
    const r = fn(req.get("Cf-Access-Authenticated-User-Email"), req.body);
    res.status(r.status || 200).json(r.error ? { error: r.error } : r);
  });
}

// ---------------------------------------------------------------- Search (src/search.js)
// One question to every app this viewer may see (apps opt in with `search: true`). GET only, nothing is written.
app.get("/_hub/search", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const email = req.get("Cf-Access-Authenticated-User-Email");
  res.json(await hubSearch.search(req.query.q, viewer(req), email, { apps: APPS, canSee, hubPath, recents: usage.rank(email, new Set(APPS.map((a) => a.key))) }));
});

// ---------------------------------------------------------------- What's new (src/whatsnew.js)
// What the family has not dismissed yet, from whatsnew.json; Dismiss is remembered per Access email. Same-origin JSON only.
app.get("/_hub/whatsnew", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(whatsNew.forViewer(viewer(req)));
});
app.get("/_hub/whatsnew/all", (req, res) => {   // HB2-12: the whole history for the /whatsnew/ page
  res.set("Cache-Control", "no-store");
  res.json({ items: whatsNew.history(viewer(req)) });
});
app.post("/_hub/whatsnew/dismiss", express.json({ limit: "1kb" }), (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  const r = whatsNew.dismiss(viewer(req), req.body && req.body.through);
  res.status(r.status || 200).json(r.error ? { error: r.error } : r);
});

// ---------------------------------------------------------------- Inbox suggestions (roadmap B.5)
// The runner (C:\Apps\Assistant\runner, as Alex) reads Alex's Gmail read-only and posts what it found; Alex approves each one here.
// Two doors: the runner's token (claim a scan / post results) and Alex himself (everything else). See src/inbox.js.
const sameOrigin = (req) => {
  const o = req.get("origin");
  if (!o) return true;
  let host = null; try { host = new URL(o).host; } catch { /* bad origin */ }
  return host === req.get("host");
};
const runnerOnly = (req, res, next) => (inbox.tokenOk(req.get("x-runner-token")) ? next() : res.status(401).json({ error: "Not allowed." }));
const alexOnly = (req, res, next) => {
  if (!viewer(req).private) return res.status(403).json({ error: "The inbox is private." });
  if (req.method !== "GET" && !sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  res.set("Cache-Control", "no-store");
  next();
};
// ---------------------------------------------------------------- Native pushes (roadmap AP.1b, src/push.js)
// The Android app's page registers its Firebase token for the signed-in person; other apps on this machine ask us to push to a person.
const pushes = createPush({ isPerson: (email) => !!viewerFor(email).name });
// Quiet hours, urgency and per-app settings sit in front of pushes.send (src/notify.js); every sender goes through notify.send.
// The house critter (src/critter.js, 2026-12-13) eats every event once, as it arrives; it keeps no person, only the kind and the time.
const critter = require("./critter").createCritter({ dataDir: pushes.dataDir });
const events = createEvents({ dataDir: pushes.dataDir, people: () => P.people(), onAdd: (e) => critter.eat(e) });
const eventVisible = (v) => (k) => { const a = APPS.find((x) => x.key === k); return !a ? (k !== "tech" || v.private) : canSee(a, v); };
// Alex picks who gets which alert kind (src/alertroutes.js, 2026-12-02); household people only, default = the caller's own recipient (Alex).
const routes = createRoutes({ dataDir: pushes.dataDir, people: () => P.people() });
const notify = createNotify({ pushes, dataDir: pushes.dataDir,
  route: (kind, to) => { const r = routes.recipients(kind, to); return r ? { to: r, app: ALERT_KINDS.get(kind).app } : null; },
  // every push is also an event for its recipient, so Today still shows what a muted app or quiet hours kept off the phone
  onEvent: (e) => events.add({ app: e.app || "hub", what: e.body ? `${e.title}: ${e.body}` : e.title, to: [e.email], link: e.link.replace(/^https:\/\/apps\.family\.example/, ""), key: e.tag }, { source: "push" }) });
const pushView = (req, res, next) => {
  const v = viewer(req);
  if (!v.email) return res.status(401).json({ error: "Sign in first." });
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  req.pushEmail = v.email;
  next();
};
app.post("/_hub/push/register", express.json({ limit: "8kb" }), pushView, (req, res) => {
  const r = pushes.register(req.pushEmail, (req.body || {}).token, req.get("user-agent"), (req.body || {}).replaces);
  res.status(r.status).json(r.error ? { error: r.error } : { ok: true });
});
app.post("/_hub/push/unregister", express.json({ limit: "8kb" }), pushView, (req, res) => {
  const r = pushes.unregister(req.pushEmail, (req.body || {}).token);
  res.status(r.status).json({ ok: true });
});
// ---- Notification settings (s5a): this person's quiet hours and, per app, on / off / daily summary. Same-origin JSON, saved by Access email.
// Only people in access\people.json; the apps listed are the ones this person may see (the same canSee rule as the tiles), plus Tech for Alex.
const notifyApps = (v) => [...APPS.filter((a) => canSee(a, v)).map((a) => ({ key: a.key, name: a.name })), ...(v.private ? [{ key: "tech", name: "Tech (HQ PC health)" }] : [])];
const notifyView = (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!v.email || !v.name) return res.status(403).json({ error: "Not a family member." });
  if (req.method !== "GET" && !sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  req.notifyViewer = v;
  next();
};
const notifyBody = (v) => {
  const st = notify.settings(v.email);
  return { quiet: st.quiet, summary_at: st.summary_at, digest: st.digest, digest_paused: notify.digestPaused(), phones: pushes.count(v.email),
    apps: notifyApps(v).map((a) => ({ ...a, mode: st.apps[a.key] || "on" })),
    kinds: routes.kindsFor(v.email).map((k) => ({ key: k.key, name: k.name, from: k.from, mode: st.kinds[k.key] || "on" })) };
};
// ---- Who gets which alert (2026-12-02): the grid of household people x alert kinds. Alex only (the private person); 403 for anyone else.
const routesView = (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!v.email || !v.private) return res.status(403).json({ error: "Only Alex can choose who gets which alert." });
  if (req.method !== "GET" && !sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  next();
};
app.get("/_hub/notify/routes", routesView, (req, res) => res.json(routes.grid()));
app.put("/_hub/notify/routes", routesView, express.json({ limit: "2kb" }), (req, res) => {
  const r = routes.set(req.body || {});
  res.status(r.status || 200).json(r.error ? { error: r.error } : r);
});
app.get("/_hub/notify/settings", notifyView, (req, res) => res.json(notifyBody(req.notifyViewer)));
app.put("/_hub/notify/settings", notifyView, express.json({ limit: "4kb" }), (req, res) => {
  const v = req.notifyViewer;
  const r = notify.setSettings(v.email, req.body, new Set(notifyApps(v).map((a) => a.key)), new Set(routes.kindsFor(v.email).map((k) => k.key)));
  res.status(r.status || 200).json(r.error ? { error: r.error } : notifyBody(v));
});
app.post("/_hub/notify/test", notifyView, express.json({ limit: "1kb" }), async (req, res) => {
  const v = req.notifyViewer;
  const r = await pushes.send({ to: v.email, title: "Family HQ test", body: "Notifications are working.", link: "https://apps.family.example/notifications/", tag: "notify-test", source: "settings" });
  res.json({ sent: r.sent || 0, skipped: r.skipped, error: r.error });
});
// ---- Event feed (s5b, src/events.js). Apps report what happened once; each person reads their own stream. Same door rules as push/send.
app.post("/_hub/events", express.json({ limit: "4kb" }), (req, res) => {
  if (req.get("cf-ray") || !pushes.tokenOk(req.get("x-push-token"))) return res.status(401).json({ error: "Not allowed." });
  const b = req.body || {};
  const r = events.add(b, { source: typeof b.source === "string" ? b.source.slice(0, 30) : "app" });
  res.status(r.status).json(r.error ? { error: r.error } : { ok: true, stored: r.stored });
});
app.get("/_hub/events", (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!v.email || !v.name) return res.json({ events: [] });
  const keys = new Map(APPS.map((a) => [a.key, a]));
  res.json({ events: events.list(v.email, { days: req.query.days, limit: req.query.limit, hideDismissed: req.query.hide === "1", canSee: (k) => !keys.has(k) ? (k !== "tech" || v.private) : canSee(keys.get(k), v) }) });
});

// The desktop's graphics card as a job runner (2026-12-14, src/gpu.js): one queue, one type list, one token and door, one sleep rule.
// Apps post jobs on loopback; the desktop's worker comes in through the GPU door (its own listener below). Tests replace app.locals.gpu.
// Awake-while "immich-ml" (src/immich.js): Immich's ML queues on the N150 run only while the desktop's ML server answers and nobody is at it.
let gpu = null;
const immichMl = require("./immich").createImmichMl({ dataDir: pushes.dataDir, userActive: () => !!gpu && gpu.userActive() });
gpu = require("./gpu").createGpu({ dataDir: pushes.dataDir, awakeChecks: { "immich-ml": immichMl.check } });
app.locals.gpu = gpu;
gpu.mount(app);

app.post("/_hub/events/read", (req, res) => {   // HB2-8: "I have seen them"; moves this person's read pointer to now
  res.set("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  const v = viewer(req);
  if (!v.email || !v.name) return res.status(401).json({ error: "Sign in first." });
  res.json(events.markRead(v.email));
});
// Kids loop (2026-12-02): the viewer's unseen "well done" cheers (events.js); the page shows them with familyUI.cheers() and marks them seen.
app.get("/_hub/cheers", (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  res.json({ cheers: v.email && v.name ? events.cheers(v.email) : [] });
});
app.post("/_hub/cheers/seen", express.json({ limit: "2kb" }), (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  const v = viewer(req);
  if (!v.email || !v.name) return res.status(401).json({ error: "Sign in first." });
  res.json(events.cheerSeen(v.email, (req.body || {}).ids));
});
app.post("/_hub/events/dismiss", express.json({ limit: "4kb" }), (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  const v = viewer(req);
  if (!v.email || !v.name) return res.status(401).json({ error: "Sign in first." });
  const b = req.body || {};
  res.json(events.dismiss(v.email, b.all === true ? "all" : b.ids));
});

// ---- The friction lab, step 1 (2026-12-13, src/friction.js): the SHAPE of use (pages, time, left forms, empty searches, dead taps,
// slow loads, script errors), never content. shared/usage.js posts here (text/plain, so sendBeacon works); only people in people.json
// are recorded. Grammy's phone page goes through Grammy's relay (token door below). Kept 90 days; each person sees their own (/about-me/),
// Alex sees counts per person on Tech.
const friction = createFriction();
const frictionBody = express.text({ type: () => true, limit: "8kb" });
const parseFriction = (t) => { try { return JSON.parse(typeof t === "string" ? t : ""); } catch { return null; } };
app.post("/_hub/usage", frictionBody, (req, res) => {
  res.set("Cache-Control", "no-store");
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  const v = viewer(req);
  if (!v.email || !v.name) return res.status(401).json({ error: "Sign in first." });
  const r = friction.accept(v.email, deviceClass(req.get("user-agent")), parseFriction(req.body));
  res.status(r.status).json(r.error ? { error: r.error } : { stored: r.stored, refused: r.refused });
});
app.post("/_hub/usage/relay", frictionBody, (req, res) => {   // Grammy's server, on this machine only (same door rule as /_hub/events)
  if (req.get("cf-ray") || !pushes.tokenOk(req.get("x-push-token"))) return res.status(401).json({ error: "Not allowed." });
  const b = parseFriction(req.body) || {};
  if (b.who !== "grammy") return res.status(400).json({ error: "Only Grammy is relayed." });
  const r = friction.accept("grammy", deviceClass(b.ua), b);
  res.status(r.status).json(r.error ? { error: r.error } : { stored: r.stored, refused: r.refused });
});
app.get("/_hub/usage/mine", (req, res) => {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!v.email || !v.name) return res.status(401).json({ error: "Sign in first." });
  res.json({ name: v.name, ...friction.mine(v.email) });
});
app.get("/_hub/usage/counts", techOnly, (req, res) => {
  res.set("Cache-Control", "no-store");
  const c = friction.counts();
  const label = (p) => (p === "grammy" ? "Grammy" : viewerFor(p).name || "someone no longer listed");
  res.json({ ...c, people: c.people.map(({ person, ...rest }) => ({ name: label(person), ...rest })) });
});
const frictionPrune = () => { try { friction.prune(); } catch { /* next time */ } };
if (!process.env.NODE_TEST_CONTEXT) { setTimeout(frictionPrune, 60000).unref(); setInterval(frictionPrune, 6 * 3600 * 1000).unref(); }

// Apps on this machine only: the shared token (data\push-token.txt) AND not through Cloudflare (it adds Cf-Ray).
app.post("/_hub/push/send", express.json({ limit: "4kb" }), async (req, res) => {
  if (req.get("cf-ray") || !pushes.tokenOk(req.get("x-push-token"))) return res.status(401).json({ error: "Not allowed." });
  const b = req.body || {};
  const r = await notify.send({ to: b.to, title: b.title, body: b.body, link: b.link, tag: b.tag, urgency: b.urgency, app: b.app, quiet: b.quiet === true, clear: b.clear === true, retry: b.retry === true, kind: typeof b.kind === "string" ? b.kind : undefined, source: typeof b.source === "string" ? b.source.slice(0, 30) : "local" });
  const { status, ...rest } = r;
  res.status(status).json(rest);
});

app.post("/_hub/inbox/runner/claim", express.json({ limit: "4kb" }), runnerOnly, (req, res) => res.json(inbox.claim()));
app.post("/_hub/inbox/runner/results", express.json({ limit: "400kb" }), runnerOnly, (req, res) => {
  const r = inbox.results(req.body || {});
  res.status(r.ok ? 200 : r.status).json(r);
});
app.get("/_hub/inbox", alexOnly, (req, res) => res.json(inbox.list()));
app.get("/_hub/inbox/status", alexOnly, (req, res) => res.json(inbox.status()));
app.post("/_hub/inbox/scan-now", express.json({ limit: "1kb" }), alexOnly, (req, res) => res.json(inbox.scanNow()));
const inboxId = (req, res, next) => (/^[0-9a-f]{12}$/.test(req.params.id) ? next() : res.status(400).json({ error: "Bad id." }));
const send = (res, r) => res.status(r.status).json(r.error ? { error: r.error } : r);
app.post("/_hub/inbox/:id/apply", express.json({ limit: "1kb" }), alexOnly, inboxId, async (req, res) => send(res, await inbox.apply(req.params.id, viewer(req).email || "alex@example.com", { new_trip: !!(req.body && req.body.new_trip === true) })));
app.post("/_hub/inbox/:id/unapply", express.json({ limit: "1kb" }), alexOnly, inboxId, async (req, res) => send(res, await inbox.unapply(req.params.id, viewer(req).email || "alex@example.com")));
app.post("/_hub/inbox/:id/dismiss", express.json({ limit: "1kb" }), alexOnly, inboxId, (req, res) => send(res, inbox.dismiss(req.params.id, viewer(req).email)));
app.post("/_hub/inbox/:id/restore", express.json({ limit: "1kb" }), alexOnly, inboxId, (req, res) => send(res, inbox.restore(req.params.id)));

// ---------------------------------------------------------------- The Sunday folder (chief of staff step 1, 2026-12-12, src/chiefofstaff.js), Alex only
// Sunday 06:00 the runner (the inbox scan's token) reads House, Vehicles and Trips with read-only tools and posts up to 5 ranked decisions;
// one item on Alex's Today all week, one push Sunday 08:00 (sundayPushTick below), the page /sunday/.
const sunday = createChiefOfStaff();
app.post("/_hub/sunday/runner/claim", express.json({ limit: "4kb" }), runnerOnly, (req, res) => res.json(sunday.claim()));
app.post("/_hub/sunday/runner/results", express.json({ limit: "100kb" }), runnerOnly, (req, res) => reply(res, sunday.results(req.body || {})));
app.get("/_hub/sunday", alexOnly, (req, res) => res.json(sunday.list()));
app.get("/sunday", (req, res, next) => (req.originalUrl.split("?")[0] === "/sunday" ? res.redirect(302, "/sunday/") : next()));
app.use("/sunday", (req, res, next) => (viewer(req).private ? next() : res.status(403).type("text/plain").send("The Sunday folder is Alex's.")));

// ---------------------------------------------------------------- Tax documents tracker (2026-12-11, src/taxes.js), Alex + Sam
// The runner (the inbox scan's token) fetches tax-form emails from Alex's Gmail read-only; the rules in taxes.js tick the forms. One push
// to Alex and Sam, once a year, when every form has arrived. The page is public/taxes/ (adults only, like the data).
const taxes = createTaxes({
  onAllArrived: (year, n) => {
    const to = P.people().filter((x) => x.adult).map((x) => x.email);
    notify.send({ to, title: `All ${year} tax forms are in`, body: `Every form on the list (${n}) has arrived. Time to do the taxes.`,
      link: "/taxes/", tag: `taxes-${year}`, urgency: "normal", app: "hub", source: "taxes" }).catch((e) => console.error("taxes push:", e.message));
  },
});
const adultsOnly = (req, res, next) => {
  const v = viewer(req);
  if (!v.adults || v.extended) return res.status(403).json({ error: "The tax list is for Alex and Sam." });
  if (req.method !== "GET" && !sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  res.set("Cache-Control", "no-store");
  next();
};
const taxId = (req, res, next) => (/^[0-9a-f]{12}$/.test(req.params.id) ? next() : res.status(400).json({ error: "Bad id." }));
const whoName = (req) => viewer(req).name || null;
const reply = (res, r) => res.status(r.status || 200).json(r.error ? { error: r.error } : r);
app.post("/_hub/taxes/runner/claim", express.json({ limit: "4kb" }), runnerOnly, (req, res) => res.json(taxes.claim()));
app.post("/_hub/taxes/runner/results", express.json({ limit: "200kb" }), runnerOnly, (req, res) => reply(res, taxes.results(req.body || {})));
// On-call engineer, trial (2026-12-12): an incident report per problem red for 15 min, at most 3 a night, written by the Assistant runner
// with read-only tools over a folder it gathers; stored in data/oncall/ and shown on the Tech page. No push, no fixes. See src/oncall.js.
const oncall = require("./oncall");
app.locals.oncall = oncall.makeStore({ dir: path.dirname(HEALTH_FILE) });
app.locals.appsRoot = path.join(__dirname, "..", "..");   // tests replace it
const appDirsFor = (p) => { try { return fs.readdirSync(app.locals.appsRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).filter((d) => timeline.rowMatchesDir(p, d)); } catch { return []; } };
app.post("/_hub/oncall/runner/claim", express.json({ limit: "4kb" }), runnerOnly, async (req, res) => {
  const now = Date.now();
  const log = problemLog.read(PROBLEM_LOG_FILE);
  const problems = problemLog.list(log);
  const next = app.locals.oncall.due(problems, now);
  if (!next) return res.json({ job: null });
  let events = [];
  try { ({ events } = await app.locals.timelineSources(now - 2 * 86400e3, now)); } catch { events = []; }
  events.push(...timeline.windowsEvents(log.machine));
  const entry = (p) => ({ ...timeline.build({ problems: [p], events, days: 30, now })[0], cause: timeline.cause(p, events, problems) });
  res.json(app.locals.oncall.claim({ problems, timelineEntry: entry, appDirs: appDirsFor(next), now }));
});
app.post("/_hub/oncall/runner/results", express.json({ limit: "64kb" }), runnerOnly, (req, res) => reply(res, app.locals.oncall.results(req.body || {})));
app.get("/_hub/oncall", techOnly, (req, res) => { res.set("Cache-Control", "no-store"); res.json({ reports: app.locals.oncall.list() }); });
app.post("/_hub/oncall/:id/useful", express.json({ limit: "1kb" }), techOnly, (req, res) => reply(res, app.locals.oncall.mark(req.params.id, (req.body || {}).useful)));
// DNS per device (2026-12-13): the nightly job (scripts/dns-devices-job.js) posts per-day lookup counts from Technitium's query log;
// only a direct local caller (no Cf-Ray, no forwarding header, loopback socket) may post. Alex reads the card on the Tech page. See src/dnsdevices.js.
const dnsdevices = require("./dnsdevices");
app.locals.dns = dnsdevices.makeStore({ dir: path.dirname(HEALTH_FILE) });
const localDirect = (req) => !req.get("cf-ray") && !req.get("x-forwarded-for") && /^(::1|(::ffff:)?127\.0\.0\.1)$/.test(String(req.socket.remoteAddress || ""));
app.post("/_hub/dns/ingest", express.json({ limit: "4mb" }), (req, res) => (localDirect(req) ? reply(res, app.locals.dns.ingest(req.body)) : res.status(403).json({ error: "Local only." })));
app.get("/_hub/dns", techOnly, (req, res) => { res.set("Cache-Control", "no-store"); res.json(app.locals.dns.report()); });
// Tripwire (2026-12-12, C:\Apps\Tripwire): after its learning week Alex approves the proposed allow-list on the Tech page. The hub passes
// the ticked addresses to Tripwire's own API (127.0.0.1:8840, direct local callers only), which refuses any address it did not propose.
app.locals.tripwireUrl = process.env.TRIPWIRE_URL || "http://127.0.0.1:8840";   // tests replace it
app.post("/_hub/tripwire/allow", techOnly, express.json({ limit: "8kb" }), async (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Not allowed." });
  const ips = (req.body || {}).ips;
  if (!Array.isArray(ips) || ips.length > 200 || !ips.every((x) => typeof x === "string" && /^\d{1,3}(\.\d{1,3}){3}$/.test(x))) return res.status(400).json({ error: "ips must be a list of addresses" });
  try {
    const r = await fetch(`${app.locals.tripwireUrl}/api/allow`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ips }), signal: AbortSignal.timeout(5000) });
    res.status(r.status).json(await r.json().catch(() => ({ error: `Tripwire answered ${r.status}` })));
  } catch { res.status(502).json({ error: "Tripwire is not answering." }); }
});
app.get("/_hub/taxes", adultsOnly, (req, res) => res.json(taxes.list()));
app.post("/_hub/taxes/scan-now", express.json({ limit: "1kb" }), adultsOnly, (req, res) => res.json(taxes.scanNow()));
app.post("/_hub/taxes/forms", express.json({ limit: "2kb" }), adultsOnly, (req, res) => reply(res, taxes.addForm(req.body, whoName(req))));
app.post("/_hub/taxes/forms/:id", express.json({ limit: "2kb" }), adultsOnly, taxId, (req, res) => reply(res, taxes.setForm(req.params.id, req.body, whoName(req))));
app.delete("/_hub/taxes/forms/:id", adultsOnly, taxId, (req, res) => reply(res, taxes.removeForm(req.params.id)));
app.post("/_hub/taxes/unsorted/:id/add", express.json({ limit: "2kb" }), adultsOnly, taxId, (req, res) => reply(res, taxes.unsortedAdd(req.params.id, req.body, whoName(req))));
app.post("/_hub/taxes/unsorted/:id/dismiss", express.json({ limit: "1kb" }), adultsOnly, taxId, (req, res) => reply(res, taxes.unsortedDismiss(req.params.id)));
app.get("/taxes", (req, res, next) => (req.originalUrl.split("?")[0] === "/taxes" ? res.redirect(302, "/taxes/") : next()));
app.use("/taxes", (req, res, next) => { const v = viewer(req); return v.adults && !v.extended ? next() : res.status(403).type("text/plain").send("The tax list is for Alex and Sam."); });

// ---------------------------------------------------------------- My calendars (roadmap C.1)
// Which Google calendars show on this person's Today. Saved by Access email; a calendar's `access` in calendars.json decides who may
// pick it. Saving takes same-origin JSON only, like the Ask box.
app.get("/_hub/calendars", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(calendar.picker(viewer(req)));
});
app.put("/_hub/calendars", express.json({ limit: "4kb" }), (req, res) => {
  const o = req.get("origin");
  if (o) { let host = null; try { host = new URL(o).host; } catch { /* bad origin */ } if (host !== req.get("host")) return res.status(403).json({ error: "Not allowed." }); }
  const v = viewer(req);
  try {
    calendar.setSelected(v, req.body && req.body.selected);
    res.set("Cache-Control", "no-store");
    res.json(calendar.picker(v));
  } catch (e) {
    res.status(e.status || 500).json({ error: e.status ? e.message : "Couldn't save that." });
  }
});

// ---------------------------------------------------------------- Ask box (roadmap B.1 phase 3)
//
// The Today page's "Ask" box. The hub only forwards: the question and the viewer's Access email go to the household
// assistant service (C:\Apps\Assistant) with the HUB token, which can do nothing but submit a question, read that
// person's own answer and read their quota. The token is a file the installer made readable to this service only.
const ASK_URL = process.env.ASK_URL || "http://127.0.0.1:8812";
const ASK_TOKEN_FILE = process.env.ASK_TOKEN_FILE || "C:/Apps/Assistant/data/hub-token.txt";
const askToken = () => { try { return fs.readFileSync(ASK_TOKEN_FILE, "utf8").trim() || null; } catch { return null; } };

async function askForward(req, res, method, url, body) {
  res.set("Cache-Control", "no-store");
  const v = viewer(req);
  if (!v.email) return res.status(401).json({ error: "Sign in first." });
  if (v.extended) return res.status(403).json({ error: "The assistant is for the household." });   // it can read and change every app
  const token = askToken();
  if (!token) return res.status(503).json({ error: "The assistant is not set up yet." });
  try {
    const r = await fetch(ASK_URL + url, {
      method,
      headers: { "x-hub-token": token, "x-viewer-email": v.email, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    res.status(r.status).type("json").send(await r.text());
  } catch {
    res.status(503).json({ error: "The assistant isn't responding right now." });
  }
}
app.get("/_hub/ask/quota", (req, res) => askForward(req, res, "GET", "/api/ask-quota"));
app.post("/_hub/ask", express.json({ limit: "4kb" }), (req, res) => {
  // JSON only (a cross-site form cannot send it) and same-origin only.
  const o = req.get("origin");
  if (o) { let host = null; try { host = new URL(o).host; } catch { /* bad origin */ } if (host !== req.get("host")) return res.status(403).json({ error: "Not allowed." }); }
  askForward(req, res, "POST", "/api/ask", { question: req.body && req.body.question });
});
app.get("/_hub/ask/:id", (req, res) => {
  if (!/^[0-9a-f]{16}$/.test(req.params.id)) return res.status(400).json({ error: "Bad id." });
  askForward(req, res, "GET", `/api/ask/${req.params.id}`);
});

// ---------------------------------------------------------------- caching
//
// Cloudflare caches static file types (.js .css ...) at its edge AND rewrites their
// Cache-Control to max-age=14400 (4 hours) whatever the origin says - measured
// 2026-10-08 on /ledger/_shared/nav.js: origin "max-age=0" arrived as "max-age=14400",
// cf-cache-status HIT. After a redesign, phones ran the NEW page with an OLD script
// (Turf: blank tabs; House: "cannot destructure 'paid' of p.totals"; every app: a
// stale nav bar). Responses marked `private` are not cached by Cloudflare and its
// Browser Cache TTL leaves them alone, so every text asset under apps.family.example
// is sent `private, no-cache`: the browser revalidates with the ETag (a cheap 304).
// Versioned assets (`immutable`, e.g. Recomp's ?v=hash) are left cacheable.
const TEXT_ASSET = /javascript|css|html|json|manifest|svg|xml/i;
function noStaleAssets(headers) {
  if (/immutable/i.test(String(headers["cache-control"] || ""))) return;
  if (TEXT_ASSET.test(String(headers["content-type"] || ""))) {
    headers["cache-control"] = "private, no-cache";
    delete headers.expires;
  }
}
const staticOpts = { setHeaders: (res) => res.setHeader("Cache-Control", "private, no-cache") };

app.use("/_shared", express.static(SHARED, staticOpts));

// Off switch for the hub's service worker (HB-5, 2026-11-12). A bad worker would stick on every phone, so: create Hub\data\sw-off
// and /sw.js becomes a worker that deletes the hub-* caches and unregisters itself (browsers re-check /sw.js on every visit).
// Delete the file to go back to the real one. No restart needed.
const SW_OFF_FILE = process.env.SW_OFF_FILE || path.join(__dirname, "..", "data", "sw-off");
const SW_KILL = `// Hub service worker switched OFF (Hub\\data\\sw-off exists): clear the hub caches and unregister.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  const ks = await caches.keys(); await Promise.all(ks.filter((k) => k.startsWith('hub-')).map((k) => caches.delete(k)));
  await self.registration.unregister();
  (await self.clients.matchAll({ type: 'window' })).forEach((c) => c.navigate(c.url).catch(() => {}));
})()));
`;
app.get("/sw.js", (req, res, next) => {
  if (!fs.existsSync(SW_OFF_FILE)) return next();
  res.set({ "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "private, no-cache" }).send(SW_KILL);
});

// ---------------------------------------------------------------- proxy

const HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);

function rewriteCookie(c, prefix) {
  // Path=/x -> Path=/<key>/x (so Path=/ -> /<key>/); a cookie with no Path gets one.
  if (/;\s*path=/i.test(c)) return c.replace(/(;\s*path=)(\/[^;]*)/i, `$1${prefix}$2`);
  return `${c}; Path=${prefix}/`;
}

const FIRST_BYTE_MS = Number(process.env.PROXY_FIRST_BYTE_MS) || 30000;
// HB2-9: once the headers are in, an answer that then sends nothing for IDLE_MS is cut (an app that hangs mid-download no longer holds the phone's
// connection open for ever), and an upstream that dies mid-stream is counted and logged instead of silently destroying the response.
const IDLE_MS = Number(process.env.PROXY_IDLE_MS) || 10 * 60 * 1000;
const proxyStats = { midstream_errors: 0, idle_timeouts: 0, last: null };
const noteProxy = (kind, app, detail) => {
  proxyStats[kind]++; proxyStats.last = { kind, app, detail: String(detail || "").slice(0, 120), at: new Date().toISOString() };
  console.error(`[proxy] ${kind} on /${app}/: ${detail}`);
};

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Friendly page when an app does not answer (only for browser page loads).
function downPage(a, code) {
  const n = escHtml(a.name);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${n} isn't answering</title>
<style>body{font:16px system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#eee;text-align:center;padding:1rem}
@media(prefers-color-scheme:light){body{background:#f6f6f6;color:#222}}
main{max-width:26rem}h1{font-size:1.4rem}a,button{display:inline-block;min-height:44px;line-height:44px;padding:0 1.2rem;margin:.3rem;border-radius:.6rem;border:0;background:#3b82f6;color:#fff;text-decoration:none;font:inherit;cursor:pointer}
small{opacity:.6}</style></head><body><main><h1>${n} isn't answering</h1>
<p>It may be restarting. Give it a minute, then try again.</p>
<button onclick="location.reload()">Try again</button><a href="/">Back to Family HQ</a>
<p><small>${escHtml(code)}</small></p></main></body></html>`;
}

function proxy(a) {
  const target = new URL(a.target);
  const prefix = `/${a.key}`;
  // An entry may expose only ONE path of an app (a second, family-visible door onto a Alex-only app): its requests go to <target><basePath><path>.
  const base = a.basePath ? String(a.basePath).replace(/\/$/, "") : "";
  return (req, res) => {
    const who = viewer(req);
    if (!canSee(a, who)) {
      return res.status(403).type("text/plain").send(`${a.name} is private.`);
    }
    // Usage order: count a person opening an app's PAGE (a browser navigation), not its API calls, assets or other people's requests.
    if (who.email && req.method === "GET" && /text\/html/.test(req.headers.accept || "") && req.get("sec-fetch-dest") !== "iframe") usage.record(who.email, a.key);
    // An entry limited to a base path never forwards a dot-dot (plain or encoded): it must not be able to climb out of that path.
    if (base && /(^|[\/\\])(\.|%2e){2}([\/\\?]|%2f|%5c|$)/i.test(req.url || "")) return res.status(400).type("text/plain").send("Bad path.");
    // A doubled key (/scrutiny/scrutiny/web/) is what a phone that cached the old wrong 301 still asks for: send it to the real address.
    if (base && (req.url || "").startsWith(prefix + "/")) return res.redirect(302, req.url);
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
    headers.host = target.host;
    headers["x-forwarded-host"] = req.get("host") || "";
    // Not for a basePath entry: the app already sees its own full path, and the hub rewrites its redirects itself. Scrutiny (gin) adds the
    // header to its trailing-slash redirect, which then came back as /scrutiny/scrutiny/web/: a page whose every file is the HTML (2026-11-22).
    if (base) delete headers["x-forwarded-prefix"]; else headers["x-forwarded-prefix"] = prefix;
    headers["x-forwarded-proto"] = req.get("x-forwarded-proto") || (req.secure ? "https" : "http");
    viewerSign.restamp(headers);   // CR-8: drop any incoming X-Parker-Viewer, sign the email this request carries

    let firstByteTimer = null;
    const upstream = http.request(
      { hostname: target.hostname, port: target.port, method: req.method, path: base + (req.url || "/"), headers },
      (up) => {
        clearTimeout(firstByteTimer);
        const h = { ...up.headers };
        for (const k of HOP) delete h[k];
        if (h.location && h.location.startsWith("/") && !h.location.startsWith("//")) {
          if (base && (h.location === base || h.location.startsWith(base + "/"))) h.location = h.location.slice(base.length) || "/";   // back inside the entry's own world
          h.location = prefix + h.location;
        }
        // A basePath entry's 301 becomes a 302: browsers keep a 301 forever, so one wrong redirect would stick on the phone.
        const status = base && up.statusCode === 301 && h.location ? 302 : up.statusCode;
        if (h["set-cookie"]) h["set-cookie"] = [].concat(h["set-cookie"]).map((c) => rewriteCookie(c, prefix));
        if (req.method === "GET" && up.statusCode === 200) noStaleAssets(h);
        res.writeHead(status, h);
        up.pipe(res);
        let idle = null, counted = false;   // one count per response, whichever event fires first
        const arm = () => { clearTimeout(idle); idle = setTimeout(() => { counted = true; noteProxy("idle_timeouts", a.key, `no data for ${Math.round(IDLE_MS / 1000)} s`); upstream.destroy(); res.destroy(); }, IDLE_MS); };
        arm();
        up.on("data", arm);
        up.on("end", () => clearTimeout(idle));
        up.on("error", (e) => { clearTimeout(idle); if (!counted && !res.destroyed && !res.writableFinished) { counted = true; noteProxy("midstream_errors", a.key, e.code || e.message); } res.destroy(); });
        up.on("aborted", () => { clearTimeout(idle); if (!counted && !res.destroyed && !res.writableFinished) { counted = true; noteProxy("midstream_errors", a.key, "upstream closed early"); } res.destroy(); });
        res.on("close", () => clearTimeout(idle));
      }
    );
    // No first byte in FIRST_BYTE_MS = the app is hung (a slow answer still has headers long before this).
    firstByteTimer = setTimeout(() => { const e = new Error("timed out"); e.code = "ETIMEDOUT"; upstream.destroy(e); }, FIRST_BYTE_MS);
    upstream.on("close", () => clearTimeout(firstByteTimer));
    upstream.on("error", (e) => {
      clearTimeout(firstByteTimer);
      if (res.headersSent) return res.destroy();                  // (a failure after the headers is counted by the response's own handlers above)
      const code = e.code || e.message;
      if (req.method === "GET" && /text\/html/.test(req.headers.accept || "")) {
        res.status(502).type("html").set("Cache-Control", "no-store").send(downPage(a, code));
      } else {
        res.status(502).type("text/plain").send(`${a.name} is not responding (${code}).`);
      }
    });
    req.on("aborted", () => upstream.destroy());
    req.pipe(upstream);
  };
}

// WebSockets through the hub (2026-12-01, Games Face-off on two phones). Only apps with `websocket: true` in apps.js, only a real
// "Upgrade: websocket" request, with the same three locks as a normal request: the login-token check, canSee for the viewer, and the prefix
// stripped. After the app's 101 the two sockets are simply piped together (no idle cut: the app pings, and either side closing ends both).
function onUpgrade(req, socket, head) {
  socket.on("error", () => { /* the phone went away: nothing to tell */ });
  const refuse = (code, text) => { try { socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`); } catch { /* gone */ } };
  const m = /^\/([a-z0-9-]+)(\/[^#]*)?$/.exec(String(req.url || ""));
  const a = m && APPS.find((x) => x.key === m[1] && x.websocket === true && !x.basePath);
  if (!a || !/^websocket$/i.test(String(req.headers.upgrade || ""))) return refuse(404, "Not found");
  const get = (n) => req.headers[String(n).toLowerCase()];
  accessJwt.check(get, "hub").then((r) => {
    jwtReport.note(r, { email: get("cf-access-authenticated-user-email"), path: req.url });
    if (!r.allow) return refuse(403, "Sign-in could not be confirmed");
    if (!canSee(a, viewerFor(get("cf-access-authenticated-user-email")))) return refuse(403, `${a.name} is private.`);
    const target = new URL(a.target), prefix = `/${a.key}`;
    const headers = { ...req.headers, host: target.host, "x-forwarded-host": req.headers.host || "", "x-forwarded-prefix": prefix, "x-forwarded-proto": req.headers["x-forwarded-proto"] || "http" };
    viewerSign.restamp(headers);   // CR-8
    const up = http.request({ hostname: target.hostname, port: target.port, method: "GET", path: m[2] || "/", headers });
    up.setTimeout(FIRST_BYTE_MS, () => up.destroy(new Error("timed out")));
    up.on("upgrade", (res, upSocket, upHead) => {
      up.setTimeout(0);
      upSocket.on("error", () => socket.destroy());
      let raw = `HTTP/1.1 ${res.statusCode} ${res.statusMessage || "Switching Protocols"}\r\n`;
      for (let i = 0; i < res.rawHeaders.length; i += 2) raw += `${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`;
      socket.write(raw + "\r\n");
      if (upHead && upHead.length) socket.write(upHead);
      if (head && head.length) upSocket.write(head);
      upSocket.pipe(socket); socket.pipe(upSocket);
      socket.on("close", () => upSocket.destroy()); upSocket.on("close", () => socket.destroy());
    });
    up.on("response", (res) => {   // the app said no (401 / 403 / 404): pass its answer on
      let raw = `HTTP/1.1 ${res.statusCode} ${res.statusMessage || ""}\r\nConnection: close\r\n`;
      for (let i = 0; i < res.rawHeaders.length; i += 2) if (!/^(connection|transfer-encoding|keep-alive)$/i.test(res.rawHeaders[i])) raw += `${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}\r\n`;
      socket.write(raw + "\r\n"); res.pipe(socket);
    });
    up.on("error", (e) => refuse(502, `${a.name} is not responding (${e.code || e.message}).`));
    up.end();
  }, () => refuse(500, "Server error"));
}

// Disk health in the family look (2026-11-22, Alex): the hub's own page answers /scrutiny/ itself (before the proxy below), and reads
// Scrutiny's data through that proxy (/scrutiny/api/...). Scrutiny's own screen is still at /scrutiny/web/. Alex only, like the entry.
const DISKS_PAGE = path.join(__dirname, "..", "public", "disks", "index.html");
app.use("/disks", techOnly);   // the file also sits in public\, so the static handler must not show it to anyone else
app.get("/scrutiny/", (req, res, next) => {
  if (req.originalUrl.split("?")[0] !== "/scrutiny/") return next();   // routing is not strict: /scrutiny goes on to its redirect
  const a = APPS.find((x) => x.key === "scrutiny");
  if (!a) return next();
  const who = viewer(req);
  if (!canSee(a, who)) return res.status(403).type("text/plain").send(`${a.name} is private.`);
  if (who.email && /text\/html/.test(req.headers.accept || "")) usage.record(who.email, a.key);
  res.set("Cache-Control", "private, no-cache");
  res.sendFile(DISKS_PAGE);
});

for (const a of APPS) {
  // /house -> /house/  (relative URLs in the app need the trailing slash)
  // (express routing is not strict, so this route also sees /house/ - pass that on)
  app.get(`/${a.key}`, (req, res, next) => {
    const [p, q] = req.originalUrl.split(/\?(.*)/s);
    if (p !== `/${a.key}`) return next();
    res.redirect(302, `/${a.key}/${q ? `?${q}` : ""}`);
  });
  app.use(`/${a.key}`, proxy(a)); // express strips the mount path from req.url
}

// Hub's own pages last, so an app path always wins.
app.use(express.static(path.join(__dirname, "..", "public"), { index: "index.html", ...staticOpts }));

if (require.main === module) {
  try { inbox.runnerToken(); } catch (e) { console.error("inbox runner token:", e.message); }   // so the AssistantRunner can read it
  http.createServer(app).on("upgrade", onUpgrade).listen(PORT, HOST, () => console.log(`Family hub on http://${HOST}:${PORT}`));
  // Home Assistant's way in (AP.1d): POST /push only, firewalled to 10.20.4.59, shared secret in data\door-secret.txt.
  notify.start();   // delivers what quiet hours held, once a minute
  // "Your <year> is ready" on Dec 26 (src/year.js pushDue): checked every 10 minutes, sent once a year (data\year-push.json).
  setInterval(() => yearPushTick().then((r) => r && console.log("year push:", JSON.stringify({ year: r.year, to: r.to, sent: r.result.sent, held: r.result.held })))
    .catch((e) => console.error("year push:", e.message)), 10 * 60e3).unref();
  // The time capsule's pushes (Dec 24 household, Dec 31 Alex, each 18th birthday Alex): every 10 minutes, each once (data\capsule.json).
  setInterval(() => capsule.pushTick((m) => notify.send(m)).then((r) => r.length && console.log("capsule push:", JSON.stringify(r.map((x) => ({ key: x.key, to: x.to })))))
    .catch((e) => console.error("capsule push:", e.message)), 10 * 60e3).unref();
  // The Sunday folder's push (Sunday from 08:00, once a week, data\chief-of-staff\sunday.json): every 10 minutes.
  setInterval(() => sunday.pushTick((m) => notify.send(m)).then((r) => r && console.log("sunday push:", JSON.stringify({ week: r.week, sent: r.result && r.result.sent, held: r.result && r.result.held })))
    .catch((e) => console.error("sunday push:", e.message)), 10 * 60e3).unref();
  const DOOR_PORT = Number(process.env.PUSH_DOOR_PORT || 8825);
  const doorServer = http.createServer(createDoor({ pushes: notify, dataDir: pushes.dataDir }));
  doorServer.on("error", (e) => console.error("Push door not started:", e.message));   // never takes the hub down with it
  doorServer.listen(DOOR_PORT, "0.0.0.0", () => console.log(`Push door on 0.0.0.0:${DOOR_PORT} (POST /push only)`));
  // The GPU door (src/gpu.js): the desktop's worker only (firewall + sender check + token in data\gpu-token.txt). Wake-on-LAN once a minute.
  const GPU_DOOR_PORT = Number(process.env.GPU_DOOR_PORT || 8834);
  const gpuDoor = http.createServer(gpu.door());
  gpuDoor.on("error", (e) => console.error("GPU door not started:", e.message));
  gpuDoor.listen(GPU_DOOR_PORT, "0.0.0.0", () => console.log(`GPU door on 0.0.0.0:${GPU_DOOR_PORT} (the desktop only)`));
  setInterval(() => gpu.wakeTick().then((r) => r.wake && console.log("gpu wake:", r.reason)).catch((e) => console.error("gpu wake:", e.message)), 60e3).unref();
}

module.exports = { gpu, critterReset, critterContext, proxyStats, app, onUpgrade, rewriteCookie, pushes, notify, events, jwtReport, routes, yearPushTick, capsule, sunday };
