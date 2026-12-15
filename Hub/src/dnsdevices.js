/*
 * dnsdevices.js - "The kitchen's first words: DNS per device" (2026-12-13). Alex only, on the Tech page.
 *
 * Technitium's Query Logs (Sqlite) app keeps 7 days of raw lookups. A nightly job (scripts\dns-devices-job.js, task DnsDevicesNightly)
 * reads them through Technitium's API and posts per-day counts: client address -> registrable domain -> lookups. This module keeps those
 * counts 90 days (data\dns-devices.json) and turns them into three findings for the weekly card:
 *   1. the chattiest device of the last 7 days,
 *   2. new domains a WATCHED device asked for in the last 3 days (after a firmware change, say),
 *   3. WATCHED devices quiet for 24 h or more (they also become a Today item for Alex, no push).
 * Watched devices are a hand-kept list, data\dns-watched.json: {"devices":[{"name":"WashTower","ip":"10.20.4.70"}]}. Phones are not on
 * it, so leaving the house never counts. A broken file keeps the last good copy. Nothing here blocks anything.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const TZ = "America/Chicago";

const KEEP_DAYS = 90;
const CHATTY_DAYS = 7;
const NEW_DOMAIN_DAYS = 3;
const MIN_HISTORY_DAYS = 7;       // before this many earlier days of a device's own lookups, "new domain" means nothing
const QUIET_H = 24;
const FRESH_H = 36;               // a store older than this means the job is broken: say so, never claim a device is quiet
const MAX_DOMAINS_PER_DEVICE_DAY = 300;
const IP = /^[0-9a-f:.]{3,45}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "ac", "edu"]);

const dayOf = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(ms));
const addDays = (iso, n) => new Date(Date.parse(iso + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// "api.samsungcloud.com." -> "samsungcloud.com"; "x.y.bbc.co.uk" -> "bbc.co.uk"; an address stays whole.
function registrable(name) {
  const n = String(name || "").trim().toLowerCase().replace(/\.$/, "");
  if (!n || /^[0-9.]+$/.test(n) || n.includes(":")) return n;
  const p = n.split(".");
  if (p.length <= 2) return n;
  const take = p[p.length - 1].length === 2 && SECOND_LEVEL.has(p[p.length - 2]) ? 3 : 2;
  return p.slice(-take).join(".");
}

// Query-log rows [{timestamp, clientIpAddress, qname}] -> { days: {date: {ip: {domain: count}}}, last: {ip: iso}, first: iso }.
function aggregate(rows) {
  const days = {}, last = {};
  let first = null;
  for (const r of rows || []) {
    const ms = Date.parse(r && r.timestamp);
    const ip = String((r && r.clientIpAddress) || "").replace(/^::ffff:/, "");
    const dom = registrable(r && r.qname);
    if (!Number.isFinite(ms) || !IP.test(ip) || !dom) continue;
    const d = dayOf(ms);
    const dev = ((days[d] = days[d] || {})[ip] = days[d][ip] || {});
    dev[dom] = (dev[dom] || 0) + 1;
    if (!last[ip] || ms > Date.parse(last[ip])) last[ip] = new Date(ms).toISOString();
    if (!first || ms < Date.parse(first)) first = new Date(ms).toISOString();
  }
  return { days, last, first };
}

// Keep the busiest domains of one device-day and fold the rest into "(other)".
function capDomains(dev) {
  const entries = Object.entries(dev).filter(([, n]) => Number.isFinite(n) && n > 0);
  if (entries.length <= MAX_DOMAINS_PER_DEVICE_DAY) return Object.fromEntries(entries);
  entries.sort((a, b) => b[1] - a[1]);
  const out = Object.fromEntries(entries.slice(0, MAX_DOMAINS_PER_DEVICE_DAY));
  out["(other)"] = entries.slice(MAX_DOMAINS_PER_DEVICE_DAY).reduce((s, [, n]) => s + n, 0);
  return out;
}

const validWatched = (j) => j && Array.isArray(j.devices) && j.devices.every((d) => d && typeof d.name === "string" && d.name.trim() && IP.test(String(d.ip || "")));

function makeStore({ dir }) {
  const file = path.join(dir, "dns-devices.json");
  const watchedFile = path.join(dir, "dns-watched.json");
  const goodFile = path.join(dir, "dns-watched.good.json");
  const read = () => { try { const s = JSON.parse(fs.readFileSync(file, "utf8")); return s && s.days ? s : { days: {}, last: {}, updated: null }; } catch { return { days: {}, last: {}, updated: null }; } };
  const write = (s) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file + ".tmp", JSON.stringify(s)); fs.renameSync(file + ".tmp", file); };
  let good = null;

  // The watched list: the file when it parses, else the last good copy (memory, then the .good file), with a flag so the card can say so.
  function watched() {
    try {
      const j = JSON.parse(fs.readFileSync(watchedFile, "utf8"));
      if (!validWatched(j)) throw new Error("bad list");
      good = j.devices.map((d) => ({ name: d.name.trim(), ip: String(d.ip).trim() }));
      try { fs.writeFileSync(goodFile, JSON.stringify({ devices: good })); } catch { /* read-only is fine */ }
      return { devices: good, broken: false };
    } catch (e) {
      if (e && e.code === "ENOENT") return { devices: [], broken: false };
      if (!good) { try { const j = JSON.parse(fs.readFileSync(goodFile, "utf8")); if (validWatched(j)) good = j.devices; } catch { /* none */ } }
      return { devices: good || [], broken: true };
    }
  }

  // The job's post: days to set, `last` per client, `partial` = dates whose start the 7-day log no longer holds (never overwrite a fuller day).
  function ingest(body, now = Date.now()) {
    if (!body || typeof body.days !== "object" || !body.days) return { status: 400, error: "days is required." };
    const s = read();
    const partial = new Set(Array.isArray(body.partial) ? body.partial : []);
    let n = 0;
    for (const [date, devs] of Object.entries(body.days)) {
      if (!DATE.test(date) || !devs || typeof devs !== "object") continue;
      const clean = {};
      for (const [ip, doms] of Object.entries(devs)) {
        if (!IP.test(ip) || !doms || typeof doms !== "object") continue;
        clean[ip] = capDomains(doms);
      }
      const sum = (o) => Object.values(o).reduce((a, d) => a + Object.values(d).reduce((x, y) => x + y, 0), 0);
      if (partial.has(date) && s.days[date] && sum(s.days[date]) >= sum(clean)) continue;
      s.days[date] = clean; n++;
    }
    for (const [ip, at] of Object.entries(body.last || {})) {
      if (IP.test(ip) && Number.isFinite(Date.parse(at)) && (!s.last[ip] || Date.parse(at) > Date.parse(s.last[ip]))) s.last[ip] = new Date(Date.parse(at)).toISOString();
    }
    const cutoff = dayOf(now - KEEP_DAYS * 864e5);
    for (const d of Object.keys(s.days)) if (d < cutoff) delete s.days[d];
    s.updated = new Date(now).toISOString();
    write(s);
    return { ok: true, days: n };
  }

  const total = (devs) => Object.values(devs || {}).reduce((a, n) => a + n, 0);

  function report(now = Date.now()) {
    const s = read();
    const w = watched();
    const today = dayOf(now);
    const dates = Object.keys(s.days).sort();
    const ageH = s.updated ? (now - Date.parse(s.updated)) / 3600e3 : null;
    const fresh = ageH !== null && ageH <= FRESH_H;
    const label = (ip) => (w.devices.find((d) => d.ip === ip) || {}).name || null;

    // 1. the chattiest devices of the last 7 days
    const from7 = addDays(today, -(CHATTY_DAYS - 1));
    const counts = {}, topDom = {};
    for (const d of dates.filter((x) => x >= from7)) for (const [ip, doms] of Object.entries(s.days[d])) {
      counts[ip] = (counts[ip] || 0) + total(doms);
      for (const [dom, n] of Object.entries(doms)) { topDom[ip] = topDom[ip] || {}; topDom[ip][dom] = (topDom[ip][dom] || 0) + n; }
    }
    const chatty = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([ip, lookups]) => ({
      ip, name: label(ip), lookups,
      top: Object.entries(topDom[ip]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([domain, n]) => ({ domain, n })),
    }));

    // 2 + 3. the watched devices
    const fromNew = addDays(today, -(NEW_DOMAIN_DAYS - 1));
    const devices = w.devices.map((d) => {
      const lastIso = s.last[d.ip] || null;
      const hoursQuiet = lastIso ? Math.floor((now - Date.parse(lastIso)) / 3600e3) : null;
      const earlier = dates.filter((x) => x < fromNew && s.days[x][d.ip]);
      const known = new Set(earlier.flatMap((x) => Object.keys(s.days[x][d.ip])));
      const recent = {};
      for (const x of dates.filter((y) => y >= fromNew && s.days[y][d.ip])) for (const [dom, n] of Object.entries(s.days[x][d.ip])) recent[dom] = (recent[dom] || 0) + n;
      const learning = earlier.length < MIN_HISTORY_DAYS;
      const fresh_ = learning ? [] : Object.entries(recent).filter(([dom]) => !known.has(dom) && dom !== "(other)").sort((a, b) => b[1] - a[1]).slice(0, 8).map(([domain, n]) => ({ domain, n }));
      return {
        name: d.name, ip: d.ip, last: lastIso, hours_quiet: hoursQuiet,
        quiet: !!(fresh && lastIso && hoursQuiet >= QUIET_H),
        never: !lastIso,
        week: counts[d.ip] || 0,
        learning, new_domains: fresh_,
      };
    });
    return {
      updated: s.updated, fresh, days_kept: dates.length, since: dates[0] || null,
      chatty, devices, watched_broken: w.broken,
      note: "The eero's backup DNS (1.1.1.1) means a few lookups are missed.",
    };
  }

  // A watched device gone quiet: one Today item for Alex, no push.
  function todayItems(today, now = Date.now()) {
    let r;
    try { r = report(now); } catch { return []; }
    return r.devices.filter((d) => d.quiet).map((d) => ({
      app: "dns", app_name: "Tech", link: "/tech/#dns", id: `dns-quiet-${d.ip}`, due: today, tone: "warn",
      title: `${d.name} has gone quiet`,
      detail: `No lookups from ${d.name} (${d.ip}) for ${d.hours_quiet >= 48 ? `${Math.floor(d.hours_quiet / 24)} days` : `${d.hours_quiet} hours`}. It may be off, offline or on a new address.`,
    }));
  }

  return { ingest, report, todayItems, watched, file, watchedFile };
}

module.exports = { registrable, aggregate, capDomains, makeStore, QUIET_H, KEEP_DAYS, MIN_HISTORY_DAYS, dayOf };
