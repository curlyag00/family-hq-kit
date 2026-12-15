/*
 * capsule.js - the time capsule (overnight queue "Dreams grilled", 2026-12-11). Page: public/capsule/. Household only.
 *
 * Each kid writes a letter to their grown-up self, and Alex and Sam each write one to each kid, from Dec 24 to Jan 1 (Central).
 * A letter is sealed the moment it is sent: it is time-lock encrypted with drand tlock (the quicknet chain) to the first drand
 * round at or after midnight Central on the kid's 18th birthday. NO PLAIN COPY IS KEPT ANYWHERE: data/capsule.json holds only the
 * age-armored ciphertext and who wrote to whom; the text never goes to a log (the request body has its own parser that never
 * logs). Sealing needs no network: tlock encrypts with the chain's public key, which ships inside tlock-js (defaultChainInfo).
 * Opening needs the drand beacon for that round, which does not exist until the birthday; nobody, Alex included, can open early.
 *
 * With the first letter sealed for a kid each year, the hub also seals that kid's year snapshot (their own "Your <year>" cards
 * from Run, Tracks, Chores, To-do, Games and Trips, built by src/year.js as that kid) with the same lock.
 * Birth dates: typed once by Alex or Sam, seen by them only, locked once a letter is sealed for that kid.
 * Pushes (capsule.pushTick, every 10 minutes from server.js): the household on Dec 24, Alex on Dec 31 with who has not written,
 * Alex on each kid's 18th birthday. State in the same file, written before sending, so a crash never pushes twice.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const TZ = "America/Chicago";
const MAX_TEXT = 20000;
const SNAPSHOT_APPS = new Set(["run", "tracks", "chores", "todo", "games", "trips"]);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const plain = (v, n) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, n);
const kidId = (email) => crypto.createHash("sha256").update(String(email).toLowerCase()).digest("hex").slice(0, 12);

// ---- Central dates
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function central(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
// Midnight Central on a date, as epoch ms (CST is UTC-6, CDT UTC-5).
function centralMidnight(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  for (const h of [5, 6]) { const t = Date.UTC(y, m - 1, d, h); const c = central(t); if (c.date === iso && c.min === 0) return t; }
  return Date.UTC(y, m - 1, d, 6);
}
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const validDate = (iso) => { if (!ISO.test(iso)) return false; const t = Date.parse(iso + "T00:00:00Z"); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso; };
// The 18th birthday; Feb 29 opens on Mar 1 in a year with no Feb 29.
function eighteenth(birth) {
  const iso = `${Number(birth.slice(0, 4)) + 18}${birth.slice(4)}`;
  return validDate(iso) ? iso : `${iso.slice(0, 4)}-03-01`;
}
// The writing window: Dec 24 to Jan 1. -> the year it is about, or null.
function windowYear(today) {
  const md = today.slice(5);
  if (md >= "12-24") return Number(today.slice(0, 4));
  if (md === "01-01") return Number(today.slice(0, 4)) - 1;
  return null;
}
// The first round whose time is at or after `ms` (round r is published at genesis + (r - 1) * period).
function roundFor(ms, info) {
  const g = info.genesis_time * 1000, p = info.period * 1000;
  return ms <= g ? 1 : Math.ceil((ms - g) / p) + 1;
}

// ---- drand clients
// Sealing: tlock only reads the chain's info (public key, scheme, genesis, period), so a stub client is enough: no network.
const offlineClient = (info) => ({ chain: () => ({ baseUrl: "offline", info: async () => info }), get: async () => { throw new Error("offline"); }, latest: async () => { throw new Error("offline"); }, options: {} });
// Opening: the real quicknet client, with each beacon kept in the data file once fetched (beacons are public).
function cachingClient(base, store) {
  return {
    options: base.options,
    chain: () => base.chain(),
    latest: () => base.latest(),
    get: async (round) => {
      const hit = store.read().beacons[round];
      if (hit) return hit;
      const b = await base.get(round);
      store.update((d) => { d.beacons[round] = { round: b.round, randomness: b.randomness, signature: b.signature }; });
      return b;
    },
  };
}

function createCapsule(o = {}) {
  const file = o.file || process.env.CAPSULE_FILE || path.join(__dirname, "..", "data", "capsule.json");
  const now = o.now || Date.now;
  const people = o.people;
  let tl = null;
  const tlock = () => (tl = tl || o.tlock || require("tlock-js"));
  const chainInfo = () => o.chainInfo || tlock().defaultChainInfo;
  const openClient = () => o.client || cachingClient(tlock().mainnetClient(), store);

  // ---- the file: { births: {email: iso}, items: [...], beacons: {round: beacon}, pushes: {key: iso} }
  const empty = () => ({ births: {}, items: [], beacons: {}, pushes: {} });
  const store = {
    read() {
      try {
        const j = JSON.parse(fs.readFileSync(file, "utf8"));
        return { ...empty(), ...j, births: j.births || {}, items: Array.isArray(j.items) ? j.items : [], beacons: j.beacons || {}, pushes: j.pushes || {} };
      } catch { return empty(); }
    },
    write(d) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(d, null, 1));
      fs.renameSync(tmp, file);
    },
    update(fn) { const d = store.read(); fn(d); store.write(d); return d; },
  };

  // ---- who is who
  const kids = () => people.people().filter((p) => p.kid);
  const parents = () => people.people().filter((p) => p.adult);
  function role(v) {
    if (!v || !v.email || !v.name || v.extended) return null;
    const p = people.find(v.email);
    return !p ? null : p.adult ? "parent" : p.kid ? "kid" : null;
  }
  // Who writes to a kid: the kid, then each parent.
  const writersFor = (kid) => [kid, ...parents()];
  const today = () => central(now()).date;
  const opensOf = (d, kid) => (d.births[kid.email] ? eighteenth(d.births[kid.email]) : null);
  const lettersOf = (d, kid) => d.items.filter((i) => i.kid === kid.email && i.kind === "letter");

  function state(v) {
    const r = role(v);
    if (!r) return null;
    const d = store.read(), t = today(), y = windowYear(t);
    const list = r === "parent" ? kids() : kids().filter((k) => k.email === v.email);
    return {
      role: r, me: v.name, today: t,
      window: y ? { open: true, year: y, from: `${y}-12-24`, to: `${y + 1}-01-01` } : { open: false, next: `${t.slice(0, 4)}-12-24` },
      kids: list.map((k) => {
        const opens = opensOf(d, k), letters = lettersOf(d, k);
        const out = {
          id: kidId(k.email), name: k.name, letters: letters.length, opens, opened: !!(opens && t >= opens),
          writers: y ? writersFor(k).map((w) => ({ name: w.email === k.email ? `${k.name} (to self)` : w.name, sealed: letters.some((i) => i.year === y && i.by === w.email) })) : [],
        };
        const canWrite = writersFor(k).some((w) => w.email === v.email);
        out.mine = { can_write: canWrite, wrote: !!(y && letters.some((i) => i.year === y && i.by === v.email)) };
        if (r === "parent") { out.birth = d.births[k.email] || null; out.birth_locked = letters.length > 0; }
        return out;
      }),
    };
  }

  function setBirth(v, id, date) {
    if (role(v) !== "parent") return { status: 403, error: "Only Alex and Sam set birth dates." };
    const k = kids().find((x) => kidId(x.email) === id);
    if (!k) return { status: 404, error: "No such kid." };
    if (!validDate(String(date || "")) || date > today()) return { status: 400, error: "Birth date must be a real date like 2012-05-31." };
    const d = store.read();
    if (lettersOf(d, k).length) return { status: 409, error: `${k.name}'s capsule already has sealed letters, so the birth date is locked.` };
    if (eighteenth(date) <= today()) return { status: 400, error: `${k.name} would already be 18 by that date.` };
    store.update((x) => { x.births[k.email] = date; });
    return { status: 200, body: { ok: true, opens: eighteenth(date) } };
  }

  // The kid's own year cards for the snapshot (src/year.js as that kid), Run / Tracks / Chores / To-do / Games / Trips only.
  async function snapshot(year, k) {
    if (!o.assemble) return null;
    const r = await o.assemble(year, { email: k.email, name: k.name, private: false, adults: false });
    const apps = (r && Array.isArray(r.mine) ? r.mine : []).filter((s) => SNAPSHOT_APPS.has(s.key)).map((s) => ({ name: s.name, cards: s.cards }));
    const failed = !r || (!(r.mine || []).length && (r.skipped || []).length);   // every app that has cards was down: try again next letter
    return failed ? null : apps;
  }

  async function seal(v, id, text) {
    const r = role(v);
    if (!r) return { status: 403, error: "The time capsule is for the household." };
    const k = kids().find((x) => kidId(x.email) === id);
    if (!k || (r === "kid" && k.email !== v.email)) return { status: 404, error: "No such capsule." };
    if (!writersFor(k).some((w) => w.email === v.email)) return { status: 403, error: "You can't write in this capsule." };
    const t = today(), y = windowYear(t);
    if (!y) return { status: 403, error: "Writing opens on Dec 24 and closes at the end of Jan 1." };
    const body = plain(text, MAX_TEXT + 1).trim();
    if (!body) return { status: 400, error: "The letter is empty." };
    if (body.length > MAX_TEXT) return { status: 400, error: `Keep the letter under ${MAX_TEXT} characters.` };
    let d = store.read();
    const opens = opensOf(d, k);
    if (!opens) return { status: 409, error: r === "kid" ? "Ask Mom or Dad to add your birth date first." : `Add ${k.name}'s birth date first.` };
    if (opens <= t) return { status: 409, error: `${k.name} is already 18.` };
    if (lettersOf(d, k).some((i) => i.year === y && i.by === v.email)) return { status: 409, error: `You already sealed your ${y} letter to ${k.name === v.name ? "yourself" : k.name}.` };

    const info = chainInfo(), round = roundFor(centralMidnight(opens), info);
    const lock = async (obj) => tlock().timelockEncrypt(round, Buffer.from(JSON.stringify(obj), "utf8"), offlineClient(info));
    let ct;
    try { ct = await lock({ v: 1, kind: "letter", from: v.name, to: k.name, written: t, text: body }); }
    catch (e) { return { status: 503, error: `Couldn't seal the letter (${String(e.message || e).slice(0, 80)}). Nothing was saved; try again.` }; }
    const item = (kind, ctext) => ({ id: crypto.randomBytes(8).toString("hex"), kid: k.email, by: v.email, year: y, kind, sealed_at: new Date(now()).toISOString(), round, chain: info.hash, opens, ct: ctext });
    const add = [item("letter", ct)];
    if (!d.items.some((i) => i.kid === k.email && i.kind === "snapshot" && i.year === y)) {
      try {
        const apps = await snapshot(y, k);
        if (apps) add.push(item("snapshot", await lock({ v: 1, kind: "snapshot", year: y, name: k.name, taken: t, apps })));
      } catch { /* no snapshot this time; the next letter sealed for this kid tries again */ }
    }
    d = store.update((x) => {   // re-read: another letter may have been sealed while this one was being encrypted
      if (x.items.some((i) => i.kid === k.email && i.kind === "letter" && i.year === y && i.by === v.email)) return;
      for (const a of add) if (a.kind === "letter" || !x.items.some((i) => i.kid === k.email && i.kind === "snapshot" && i.year === y)) x.items.push(a);
    });
    return { status: 200, body: { ok: true, letters: lettersOf(d, k).length, opens } };
  }

  // On or after the 18th birthday, for that kid only: decrypt in memory and hand back. Nothing decrypted is written anywhere.
  async function open(v) {
    if (role(v) !== "kid") return { status: 403, error: "Only the kid whose capsule it is can open it." };
    const k = kids().find((x) => x.email === v.email);
    const d = store.read(), opens = opensOf(d, k);
    if (!opens || today() < opens) return { status: 403, error: opens ? `Your capsule opens on ${opens}.` : "Your capsule has no date yet." };
    const client = openClient(), letters = [], snapshots = [];
    try {
      for (const i of d.items.filter((x) => x.kid === k.email)) {
        const j = JSON.parse((await tlock().timelockDecrypt(i.ct, client)).toString("utf8"));
        if (i.kind === "letter") letters.push({ from: plain(j.from, 80), written: plain(j.written, 10), year: i.year, text: plain(j.text, MAX_TEXT) });
        else snapshots.push({ year: i.year, taken: plain(j.taken, 10), apps: Array.isArray(j.apps) ? j.apps : [] });
      }
    } catch (e) {
      return { status: 503, error: /too early/i.test(String(e.message)) ? "drand hasn't reached your birthday round yet. Try again in a minute." : "Couldn't reach drand to open the letters. Try again later." };
    }
    letters.sort((a, b) => a.year - b.year || a.written.localeCompare(b.written));
    snapshots.sort((a, b) => a.year - b.year);
    return { status: 200, body: { name: k.name, opens, letters, snapshots } };
  }

  // The home page card: during the window for anyone with a letter left to write; on the kid's own home for 60 days after it opens.
  function card(v) {
    const s = state(v);
    if (!s) return null;
    if (s.window.open && s.kids.some((k) => k.mine.can_write && !k.mine.wrote && k.opens && !k.opened))
      return { title: "Write a letter for the time capsule", text: `Sealed until each kid turns 18. Open until Jan 1.`, link: "/capsule/" };
    const mine = s.role === "kid" && s.kids[0];
    if (mine && mine.opened && mine.letters && s.today <= addDays(mine.opens, 60)) return { title: "Your time capsule is open", text: `${mine.letters} letters, sealed for you until today.`, link: "/capsule/" };
    return null;
  }

  // ---- pushes: returns what it sent (for the log); `send` = notify.send
  async function pushTick(send, nowMs = now()) {
    const c = central(nowMs), md = c.date.slice(5), y = Number(c.date.slice(0, 4));
    const d = store.read(), due = [];
    const alex = people.people().filter((p) => p.private).map((p) => p.email);
    if ((md === "12-24" && c.min >= 600) || md === "12-25" || md === "12-26") {
      due.push({ key: `open-${y}`, to: people.people().map((p) => p.email), title: "The time capsule is open",
        body: "Write a letter to open on an 18th birthday. Writing is open until the end of Jan 1.", tag: `capsule-open-${y}` });
    }
    const wy = (md === "12-31" && c.min >= 600) ? y : md === "01-01" ? y - 1 : null;
    if (wy) {
      const missing = kids().map((k) => {
        const got = new Set(lettersOf(d, k).filter((i) => i.year === wy).map((i) => i.by));
        if (!opensOf(d, k)) return `${k.name}: no birth date yet, so nobody can write`;
        const names = writersFor(k).filter((w) => !got.has(w.email)).map((w) => w.name);
        return names.length ? `${k.name}: ${names.join(", ")}` : null;
      }).filter(Boolean);
      if (missing.length) due.push({ key: `remind-${wy}`, to: alex, title: md === "12-31" ? "The time capsule closes tomorrow night" : "The time capsule closes tonight",
        body: `Not written yet. ${missing.join(". ")}.`, tag: `capsule-remind-${wy}` });
      else if (!d.pushes[`remind-${wy}`]) store.update((x) => { x.pushes[`remind-${wy}`] = "everyone wrote"; });
    }
    for (const k of kids()) {
      const opens = opensOf(d, k), n = lettersOf(d, k).length;
      if (!opens || !n || c.date < opens || c.date > addDays(opens, 30) || (c.date === opens && c.min < 540)) continue;
      due.push({ key: `opened-${kidId(k.email)}-${opens}`, to: alex, title: `${k.name}'s time capsule is open`,
        body: `${n} letter${n === 1 ? "" : "s"} unsealed on ${k.name}'s 18th birthday. They can read them in Family HQ.`, tag: `capsule-opened-${kidId(k.email)}` });
    }
    const sent = [];
    for (const p of due) {
      if (store.read().pushes[p.key] || !p.to.length) continue;
      store.update((x) => { x.pushes[p.key] = new Date(nowMs).toISOString(); });   // first: a crash mid-send never pushes twice
      const r = await send({ to: p.to, title: p.title, body: p.body, link: "/capsule/", tag: p.tag, urgency: "normal", app: "hub", source: "capsule" });
      sent.push({ key: p.key, to: p.to.length, result: r });
    }
    return sent;
  }

  // ---- routes. The JSON parser's errors are answered here and never logged (a bad body could hold a letter).
  function mount(app, viewerOf) {
    const express = require("express");
    const parse = express.json({ limit: "96kb" });
    const json = (req, res, next) => parse(req, res, (err) => (err ? res.status(err.status === 413 ? 413 : 400).json({ error: err.status === 413 ? "That letter is too long." : "Couldn't read that." }) : next()));
    const send = (res, r) => (r.status === 200 ? res.json(r.body) : res.status(r.status).json({ error: r.error }));
    const nostore = (req, res, next) => { res.set("Cache-Control", "no-store"); next(); };
    app.get("/_hub/capsule", nostore, (req, res) => { const s = state(viewerOf(req)); return s ? res.json(s) : res.status(403).json({ error: "The time capsule is for the household." }); });
    app.get("/_hub/capsule/card", nostore, (req, res) => res.json({ card: card(viewerOf(req)) }));
    app.put("/_hub/capsule/birth/:id", nostore, json, (req, res) => send(res, setBirth(viewerOf(req), req.params.id, req.body && req.body.date)));
    app.post("/_hub/capsule/seal/:id", nostore, json, async (req, res) => send(res, await seal(viewerOf(req), req.params.id, req.body && req.body.text)));
    app.get("/_hub/capsule/open", nostore, async (req, res) => send(res, await open(viewerOf(req))));
  }

  return { state, setBirth, seal, open, card, pushTick, mount, file };
}

module.exports = { createCapsule, eighteenth, windowYear, roundFor, centralMidnight, kidId, SNAPSHOT_APPS };
