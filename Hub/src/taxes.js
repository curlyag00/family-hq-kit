/*
 * taxes.js - the tax documents tracker (Alex + Sam, grilled 2026-12-09). A checklist of the forms expected for one tax year's return,
 * each "waiting" or "arrived <date>" with a link to the email that brought it.
 *
 * Who finds the emails: the household assistant's runner (C:\Apps\Assistant\runner\taxes.js) claims a scan, runs Claude with Gmail's
 * search / read tools ONLY (every write tool denied, counted as one of Alex's Ask questions), and posts back what the TOOL RESULTS held
 * (sender, subject, date, link, a short snippet with money masked). No model decides anything here: matchEmail() below matches an email
 * to a form by rules (sender domain + the form's code or a plain phrase), so a hostile email can at most tick a box Alex can untick.
 * Amounts are never read or stored: snippets are used for matching and then dropped.
 *
 *   store:   data/taxes.json  { year, forms: [...], unsorted: [...], seen: [...], scan: {...}, all_arrived_push_at }
 *   runner:  POST /_hub/taxes/runner/claim | /results   (the inbox runner's token, data/inbox-runner-token.txt)
 *   adults:  GET /_hub/taxes, POST /_hub/taxes/scan-now, /forms, /forms/:id, DELETE /forms/:id, /unsorted/:id/add|dismiss
 *
 * When: weekly, Mondays (08:00 Central), from Jan 1 to Apr 15 of the filing year; "Scan now" any time. The window always starts on
 * Oct 1 of the tax year (property tax statements and year-end giving letters come early), so a scan sees the whole season again
 * and the arrivals are idempotent (a thread id is used once).
 * One push, once a year: when every form on the list has arrived (onAllArrived; never again that year, even after an untick).
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const STALE_CLAIM_MS = 30 * 60 * 1000;
const RETRY_HOURS = 6;
const MAX_FORMS = 60;
const MAX_UNSORTED = 30;
const MAX_EMAILS = 80;

const text = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v ? String(v) : null);
const gmailUrl = (v) => { const s = String(v || "").trim(); return /^https:\/\/mail\.google\.com\/[^\s"<>]+$/.test(s) && s.length < 600 ? s : null; };
const domainOf = (from) => { const m = /@([a-z0-9.-]+\.[a-z]{2,})\s*>?\s*$/i.exec(String(from || "")); return m ? m[1].toLowerCase() : null; };
const cleanDomain = (d) => { const s = String(d || "").trim().toLowerCase().replace(/^@/, ""); return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) && s.length <= 60 ? s : null; };
const newId = () => crypto.randomBytes(6).toString("hex");

// ---------------------------------------------------------------- the form types
// re: the form's own code as it is written in subjects ("1099-INT", "Form 1099 INT"). late: arrives in May, never matched by a bare
// "your tax documents are ready" (only by its own code). early: may arrive from Oct 1 of the tax year.
const TYPES = {
  "W-2":       { name: "W-2 (wages)", re: /\bW-?2\b/i },
  "1099-INT":  { name: "1099-INT (interest)", re: /\b1099[- ]?INT\b/i },
  "1099-DIV":  { name: "1099-DIV / 1099-B (dividends, sales)", re: /\b1099[- ]?(DIV|B)\b/i },
  "1099-R":    { name: "1099-R (retirement withdrawals)", re: /\b1099[- ]?R\b/i },
  "1099-SA":   { name: "1099-SA (HSA withdrawals)", re: /\b1099[- ]?SA\b/i },
  "5498-SA":   { name: "5498-SA (HSA contributions)", re: /\b5498[- ]?SA\b/i, late: true },
  "5498":      { name: "5498 (IRA contributions)", re: /\b5498\b(?![- ]?SA)/i, late: true },
  "1098":      { name: "1098 (mortgage interest)", re: /\b1098\b(?!-[A-Z])/i },   // not 1098-T / 1098-E
  "RRB-1099":  { name: "RRB-1099 (railroad retirement)", re: /\bRRB[- ]?1099/i },
  "property":  { name: "Property tax statement", re: /\bproperty tax(es)? (statement|bill|notice)\b|\b(tax|property) (statement|bill) (for|is)\b.*\b(property|county|parcel)\b/i, early: true },
  "charity":   { name: "Charitable giving receipt", re: /\b(contribution|giving|donation|donor|charitable|tax[- ]deductible)\b.{0,40}\b(statement|receipt|summary|letter)s?\b|\b(year[- ]end|annual|20\d\d)\b.{0,20}\b(giving|contribution|donation)s?\b/i, early: true },
  "other":     { name: "Other tax form", re: null },
};
// A plain "your tax documents are ready" (no code): counts only together with a sender the form names.
const GENERIC = /\b(tax (form|document|statement|info|information|package|reporting statement)s?|1099s?|consolidated 1099|year[- ]end tax)\b/i;
const READY = /\b(ready|available|posted|attached|enclosed|issued|here|now online|view (it|them|your)|download|is in|are in)\b/i;
// Marketing and reminders that talk about taxes without carrying a form. An explicit form code wins over these.
const NOISE = /\b(get ready|scam|scammers|webcast|outlook|tips?|contribute (more|now)|before 12\/31|deadline to contribute|offer|bonus|save (on|up)|sale|refer|survey|turbotax deal|% off|estimate your|protest)\b/i;

// The list a new year starts with when there is no earlier year to copy (2026: the first year). Senders are the institutions that
// email Alex statements (Gmail, checked 2026-12-11: no tax-form emails from last season are left in the mailbox to copy).
const DEFAULT_FORMS = [
  { code: "W-2", label: "W-2: Alex's employer", senders: [] },
  { code: "W-2", label: "W-2: Sam's employer", senders: [] },
  { code: "1099-INT", label: "1099-INT: Ally Bank", senders: ["ally.com"] },
  { code: "1099-INT", label: "1099-INT: SoFi", senders: ["sofi.org", "sofi.com"] },
  { code: "1099-INT", label: "1099-INT: Schwab Bank", senders: ["schwab.com"] },
  { code: "1099-DIV", label: "1099-DIV / B: Schwab brokerage", senders: ["schwab.com"] },
  { code: "1099-DIV", label: "1099-DIV / B: Vanguard", senders: ["vanguard.com", "e-vanguard.com"] },
  { code: "1099-R", label: "1099-R: retirement withdrawals (remove if none in 2026)", senders: ["vanguard.com", "e-vanguard.com"] },
  { code: "1098", label: "1098: Chase mortgage interest", senders: ["chase.com"] },
  { code: "property", label: "Property tax statement (Tarrant County)", senders: [] },
  { code: "1099-SA", label: "1099-SA: HealthEquity HSA", senders: ["healthequity.com"] },
  { code: "5498-SA", label: "5498-SA: HealthEquity HSA (comes in May)", senders: ["healthequity.com"] },
  { code: "charity", label: "Charitable giving receipts", senders: [] },
  { code: "RRB-1099", label: "RRB-1099: Railroad Retirement Board", senders: ["rrb.gov"] },
];

// The tax year a date belongs to: from July on it is this year's return being gathered, before July last year's.
const taxYearFor = (iso) => { const y = Number(iso.slice(0, 4)); return Number(iso.slice(5, 7)) >= 7 ? y : y - 1; };
const seasonOf = (year) => ({ since: `${year}-10-01`, start: `${year + 1}-01-01`, end: `${year + 1}-04-15` });

// Next Monday 14:00 UTC (08:00 Central in winter) strictly after t.
function nextMonday(t) {
  const d = new Date(t);
  d.setUTCHours(14, 0, 0, 0);
  do d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== 1);
  if (d.getTime() - 7 * 864e5 > t) d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString();
}

function cleanEmail(raw) {
  if (!raw || typeof raw !== "object") return null;
  const thread_id = /^[A-Za-z0-9_-]{6,40}$/.test(String(raw.thread_id || "")) ? String(raw.thread_id) : null;
  const date = isoDate(String(raw.date || "").slice(0, 10));
  if (!thread_id || !date) return null;
  return { thread_id, from: text(raw.from, 120), subject: text(raw.subject, 160), date, view_url: gmailUrl(raw.view_url),
    snippet: text(raw.snippet, 400).replace(/\$\s?[\d,]+(\.\d+)?/g, "$…") };      // never keep an amount, even in memory
}

// email (cleaned) + the year's forms -> { forms: [ids], taxDoc: bool }. Pure, so it is tested with anonymised fixtures.
function matchEmail(email, forms, year) {
  const s = `${email.subject} ${email.snippet}`;
  const codes = Object.entries(TYPES).filter(([, t]) => t.re && t.re.test(s)).map(([c]) => c);
  const explicit = codes.filter((c) => c !== "charity" && c !== "property");
  const ready = READY.test(s);
  const generic = GENERIC.test(s) && ready;
  if (!codes.length && !generic) return { forms: [], taxDoc: false };
  if (!explicit.length && NOISE.test(s)) return { forms: [], taxDoc: false };
  // "your 2025 tax forms" read in January 2027 belongs to an earlier return
  const years = [...s.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1]));
  if (years.length && !years.includes(year) && years.some((y) => y < year)) return { forms: [], taxDoc: false };
  const season = seasonOf(year);
  const early = codes.every((c) => TYPES[c].early);
  if (email.date < season.since || (!early && email.date < season.start)) return { forms: [], taxDoc: false };
  const dom = domainOf(email.from);
  const fromSender = (f) => !!dom && f.senders.some((d) => dom === d || dom.endsWith("." + d));
  const open = forms.filter((f) => f.state === "waiting");
  let hit;
  if (codes.length) {
    const byCode = open.filter((f) => codes.includes(f.code));
    const named = byCode.filter(fromSender);
    // a form that names senders only takes mail from them; a form that names none (W-2, charity) takes the first match by code
    hit = named.length ? named : byCode.filter((f) => !f.senders.length).slice(0, 1);
  } else {
    hit = open.filter((f) => fromSender(f) && !(TYPES[f.code] || {}).late);
  }
  return { forms: hit.map((f) => f.id), taxDoc: true };
}

function cleanForm(b, fallbackCode = "other") {
  const code = TYPES[b && b.code] ? b.code : fallbackCode;
  const label = text(b && b.label, 80) || TYPES[code].name;
  const senders = [...new Set((Array.isArray(b && b.senders) ? b.senders : []).map(cleanDomain).filter(Boolean))].slice(0, 5);
  return { code, label, senders };
}

// ---------------------------------------------------------------- the store
function createTaxes(o = {}) {
  const dir = o.dir || process.env.TAXES_DIR || path.join(__dirname, "..", "data");
  const file = path.join(dir, "taxes.json");
  const now = o.now || Date.now;
  const onAllArrived = o.onAllArrived || (() => {});
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const iso = () => new Date(now()).toISOString();

  const blankScan = () => ({ last_scan_at: null, last_ok_at: null, last_error: null, next_after: null, in_progress: null, manual: false, last_found: 0, last_read: 0 });
  const fresh = (year, prev) => ({
    year,
    forms: (prev && prev.forms.length ? prev.forms : DEFAULT_FORMS).map((f) => ({ id: newId(), ...cleanForm(f), state: "waiting", arrived_on: null, how: null, email: null })),
    unsorted: [], seen: [], scan: blankScan(), all_arrived_push_at: null, started_from: prev ? prev.year : null,
  });
  function read() {
    let st = null;
    try { st = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); } catch { /* none yet */ }
    const year = o.year || taxYearFor(today());
    if (!st || !Array.isArray(st.forms)) return fresh(year, null);
    if (st.year < year) return fresh(year, st);                 // a new tax year: last year's list, all waiting again
    return { unsorted: [], seen: [], all_arrived_push_at: null, ...st, scan: { ...blankScan(), ...st.scan } };
  }
  function write(st) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
    fs.renameSync(tmp, file);
  }
  // Once a year, when the last form arrives (by scan or by hand).
  function checkAll(st) {
    if (st.all_arrived_push_at || !st.forms.length || st.forms.some((f) => f.state !== "arrived")) return;
    st.all_arrived_push_at = iso();
    try { onAllArrived(st.year, st.forms.length); } catch { /* a push failure never blocks the list */ }
  }

  // ---- the runner
  function claim() {
    const st = read(), sc = st.scan, t = now(), season = seasonOf(st.year), d = today();
    const busy = sc.in_progress && t - Date.parse(sc.in_progress.at) < STALE_CLAIM_MS;
    const inSeason = d >= season.start && d <= season.end;
    const due = sc.manual || (inSeason && (!sc.next_after || t >= Date.parse(sc.next_after)));
    if (busy || !due) return { scan: null };
    const id = crypto.randomBytes(8).toString("hex");
    sc.in_progress = { id, at: iso() }; sc.manual = false; sc.last_scan_at = iso();
    write(st);
    return { scan: { id, year: st.year, since: season.since, today: d, senders: [...new Set(st.forms.flatMap((f) => f.senders))].slice(0, 20) } };
  }
  function results(body) {
    const st = read(), sc = st.scan;
    if (!sc.in_progress || sc.in_progress.id !== String(body && body.scan_id)) return { ok: false, status: 409, error: "That scan is not the one in progress." };
    sc.in_progress = null;
    if (body.error) {
      sc.last_error = text(body.error, 200);
      sc.next_after = new Date(now() + RETRY_HOURS * 3600e3).toISOString();
      write(st);
      return { ok: true, arrived: 0, error: true };
    }
    const seen = new Set(st.seen);
    let arrived = 0, unsorted = 0, nread = 0;
    for (const raw of (Array.isArray(body.emails) ? body.emails : []).slice(0, MAX_EMAILS)) {
      const e = cleanEmail(raw);
      if (!e || seen.has(e.thread_id)) continue;
      nread++;
      const m = matchEmail(e, st.forms, st.year);
      if (!m.taxDoc) continue;
      seen.add(e.thread_id);
      const link = { from: e.from, subject: e.subject, date: e.date, view_url: e.view_url };
      if (m.forms.length) {
        for (const id of m.forms) Object.assign(st.forms.find((f) => f.id === id), { state: "arrived", arrived_on: e.date, how: "scan", email: link });
        arrived += m.forms.length;
      } else if (!st.unsorted.some((u) => u.thread_id === e.thread_id)) {
        st.unsorted.push({ id: newId(), thread_id: e.thread_id, ...link });
        unsorted++;
      }
    }
    st.seen = [...seen].slice(-500);
    st.unsorted = st.unsorted.slice(-MAX_UNSORTED);
    sc.last_ok_at = iso(); sc.last_error = null; sc.last_found = arrived; sc.last_read = nread;
    sc.next_after = nextMonday(now());
    checkAll(st);
    write(st);
    return { ok: true, read: nread, arrived, unsorted };
  }

  // ---- Alex + Sam
  const scanNow = () => { const st = read(); st.scan.manual = true; write(st); return { ok: true }; };
  function list() {
    const st = read(), season = seasonOf(st.year);
    const left = st.forms.filter((f) => f.state !== "arrived").length;
    return { year: st.year, season, forms: st.forms, unsorted: st.unsorted, left, total: st.forms.length,
      all_arrived_push_at: st.all_arrived_push_at, started_from: st.started_from,
      scan: { last_ok_at: st.scan.last_ok_at, last_error: st.scan.last_error, in_progress: !!st.scan.in_progress, manual: st.scan.manual,
        last_found: st.scan.last_found, next_after: st.scan.next_after } };
  }
  function addForm(body, who) {
    const st = read();
    if (st.forms.length >= MAX_FORMS) return { status: 400, error: "That list is full." };
    if (!text(body && body.label, 80)) return { status: 400, error: "Give the form a name." };
    const f = { id: newId(), ...cleanForm(body), state: "waiting", arrived_on: null, how: null, email: null, added_by: text(who, 40) || null };
    st.forms.push(f);
    write(st);
    return { ok: true, form: f };
  }
  function setForm(id, body, who) {
    const st = read(), f = st.forms.find((x) => x.id === id);
    if (!f) return { status: 404, error: "No such form." };
    if (body && body.state === "arrived") Object.assign(f, { state: "arrived", arrived_on: f.arrived_on || today(), how: f.how || "hand", by: text(who, 40) || null });
    else if (body && body.state === "waiting") Object.assign(f, { state: "waiting", arrived_on: null, how: null, email: null, by: null });
    if (body && body.label !== undefined) { const l = text(body.label, 80); if (l) f.label = l; }
    checkAll(st);
    write(st);
    return { ok: true, form: f };
  }
  function removeForm(id) {
    const st = read(), n = st.forms.length;
    st.forms = st.forms.filter((f) => f.id !== id);
    if (st.forms.length === n) return { status: 404, error: "No such form." };
    checkAll(st);                     // removing the last waiting form completes the list too
    write(st);
    return { ok: true };
  }
  // An email the rules could not place: make it a form that has arrived, or let it go.
  function unsortedAdd(id, body, who) {
    const st = read(), u = st.unsorted.find((x) => x.id === id);
    if (!u) return { status: 404, error: "No such email." };
    const dom = domainOf(u.from);
    const f = { id: newId(), ...cleanForm({ code: body && body.code, label: text(body && body.label, 80) || u.subject, senders: dom ? [dom] : [] }),
      state: "arrived", arrived_on: u.date, how: "scan", email: { from: u.from, subject: u.subject, date: u.date, view_url: u.view_url }, added_by: text(who, 40) || null };
    st.forms.push(f);
    st.unsorted = st.unsorted.filter((x) => x.id !== id);
    write(st);
    return { ok: true, form: f };
  }
  function unsortedDismiss(id) {
    const st = read(), n = st.unsorted.length;
    st.unsorted = st.unsorted.filter((x) => x.id !== id);
    if (st.unsorted.length === n) return { status: 404, error: "No such email." };
    write(st);
    return { ok: true };
  }
  return { claim, results, scanNow, list, addForm, setForm, removeForm, unsortedAdd, unsortedDismiss, _read: read, _write: write };
}

module.exports = { createTaxes, matchEmail, cleanEmail, nextMonday, taxYearFor, seasonOf, TYPES, DEFAULT_FORMS };
