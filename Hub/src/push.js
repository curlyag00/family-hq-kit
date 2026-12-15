/*
 * push.js - native pushes to the Android app (roadmap AP.1b, 2026-10-30).
 *
 * The app (C:\Apps\Android) hands its Firebase token to the hub page; the page registers it here against the
 * viewer's Access email. Other apps call POST /_hub/push/send on 127.0.0.1 with the shared token and name a
 * person; the hub looks up that person's phones and sends through the FCM HTTP v1 API (service account, RS256 JWT
 * signed with node:crypto, no packages).
 *
 * Nothing is sent until the Firebase service account key exists (FCM_SERVICE_ACCOUNT, default
 * C:\Apps\scripts\keys\fcm-service-account.json): until then send() only logs and says "not configured".
 * Who may be pushed is checked against access.js's people list, so a stranger's email can never be registered.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA = process.env.PUSH_DATA_DIR || path.join(__dirname, "..", "data");
const SA_FILE = process.env.FCM_SERVICE_ACCOUNT || path.join(__dirname, "..", "..", "scripts", "keys", "fcm-service-account.json");
const MAX_PER_PERSON = 6;       // phones per person; the oldest is dropped
const MAX_SENDS_PER_HOUR = 60;  // a runaway caller cannot flood a phone

function createPush({ dataDir = DATA, saFile = SA_FILE, fetchImpl = fetch, now = Date.now, isPerson = () => true } = {}) {
  const file = path.join(dataDir, "push.json");
  const tokenFile = path.join(dataDir, "push-token.txt");
  let cached = null, sends = [];

  function read() {
    try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return { phones: {} }; }
  }
  function write(s) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file + ".tmp", JSON.stringify(s, null, 2));
    fs.renameSync(file + ".tmp", file);
  }

  // The shared secret other apps send with their call. Made on first use; a service that needs it gets a read grant on this one file.
  function callerToken() {
    try { const t = fs.readFileSync(tokenFile, "utf8").trim(); if (t.length >= 32) return t; } catch { /* make one */ }
    fs.mkdirSync(dataDir, { recursive: true });
    const t = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(tokenFile, t + "\n", { mode: 0o600 });
    return t;
  }
  function tokenOk(given) {
    if (!given) return false;
    const want = Buffer.from(callerToken()), got = Buffer.from(String(given).trim());
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  const okToken = (t) => typeof t === "string" && /^[A-Za-z0-9_:\-.]{20,4096}$/.test(t);

  // replaces (AN-2): the phone's previous token, sent when Firebase rotated it, so the old one stops counting as a phone at once
  // (only from this same person's list; otherwise it would linger until a send to it failed).
  function register(email, token, label, replaces) {
    email = String(email || "").trim().toLowerCase();
    if (!email || !isPerson(email)) return { status: 403, error: "Not a family member." };
    if (!okToken(token)) return { status: 400, error: "Bad token." };
    const s = read();
    if (okToken(replaces) && replaces !== token && s.phones[email]) s.phones[email] = s.phones[email].filter((p) => p.token !== replaces);
    // a phone belongs to one person: if the token was registered to someone else (a shared phone), it moves
    for (const e of Object.keys(s.phones)) s.phones[e] = s.phones[e].filter((p) => p.token !== token);
    const list = (s.phones[email] = s.phones[email] || []);
    list.push({ token, at: new Date(now()).toISOString(), label: String(label || "").slice(0, 60) });
    while (list.length > MAX_PER_PERSON) list.shift();
    for (const e of Object.keys(s.phones)) if (!s.phones[e].length) delete s.phones[e];
    write(s);
    return { status: 200, ok: true, phones: list.length };
  }
  function unregister(email, token) {
    email = String(email || "").trim().toLowerCase();
    const s = read();
    s.phones[email] = (s.phones[email] || []).filter((p) => p.token !== token);
    if (!s.phones[email].length) delete s.phones[email];
    write(s);
    return { status: 200, ok: true };
  }
  const count = (email) => (read().phones[String(email || "").toLowerCase()] || []).length;

  // ---- FCM HTTP v1
  function account() {
    try { return JSON.parse(fs.readFileSync(saFile, "utf8")); } catch { return null; }
  }
  const b64 = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
  async function accessToken(sa) {
    if (cached && cached.exp - now() > 120e3) return cached.token;
    const iat = Math.floor(now() / 1000);
    const head = b64({ alg: "RS256", typ: "JWT" });
    const claim = b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 });
    const sig = crypto.createSign("RSA-SHA256").update(`${head}.${claim}`).sign(sa.private_key).toString("base64url");
    const r = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${sig}` }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`Google sign-in ${r.status}: ${j.error_description || j.error || "failed"}`);
    cached = { token: j.access_token, exp: now() + (j.expires_in || 3600) * 1000 };
    return cached.token;
  }

  const clean = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
  const hubLink = (l) => { l = String(l || ""); return /^https:\/\/apps\.family\.example\//.test(l) ? l : ""; };

  // What the Tech page shows: the last push that did not reach a phone (nothing sent, an error, the hourly cap) and the last that did.
  const statusFile = path.join(dataDir, "push-status.json");
  function status() {
    try { return JSON.parse(fs.readFileSync(statusFile, "utf8")); } catch { return {}; }
  }
  function record(r, title, source) {
    const st = status(), at = new Date(now()).toISOString();
    const ok = r.status === 200 && r.sent > 0;
    if (ok) st.last_ok = { at, title, source };
    else if (r.status !== 400) st.last_fail = { at, title, source, reason: r.error || r.skipped || (r.failed ? `${r.failed} send(s) failed` : "nothing sent") };
    else return r;
    try { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(statusFile + ".tmp", JSON.stringify(st)); fs.renameSync(statusFile + ".tmp", statusFile); } catch { /* best effort */ }
    return r;
  }
  const cleanTag = (t) => { t = String(t == null ? "" : t); return /^[A-Za-z0-9_.-]{1,40}$/.test(t) ? t : ""; };

  // to: one email or a list. `tag` makes a newer push about the same problem replace the older one on the phone (the app uses it
  // as the notification id). Returns { sent, failed, removed, skipped } and never throws.
  const send = async (o) => record(await sendNow(o), clean(o && o.title, 80), (o && o.source) || "local");
  async function sendNow({ to, title, body, link, tag, quiet, clear, app, urgency }) {
    const emails = [].concat(to || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    title = clean(title, 80); body = clean(body, 300);
    if (!emails.length || !title) return { status: 400, error: "Need to and title." };
    while (sends.length && now() - sends[0] > 3600e3) sends.shift();
    if (sends.length >= MAX_SENDS_PER_HOUR) return { status: 429, error: "Too many pushes this hour." };
    const s = read();   // only sends that reach a phone count toward the cap: a caller retrying through an outage must not use it up
    const targets = emails.flatMap((e) => (s.phones[e] || []).map((p) => ({ email: e, token: p.token })));
    if (!targets.length) return { status: 200, sent: 0, skipped: "no phone registered" };
    const sa = account();
    if (!sa || !sa.project_id || !sa.private_key) return { status: 200, sent: 0, skipped: "push is not configured (no Firebase service account key yet)" };
    let at;
    try { at = await accessToken(sa); } catch (e) { return { status: 502, error: e.message }; }
    let sent = 0, failed = 0, removed = 0;
    const data = { title, body, ...(hubLink(link) ? { link: hubLink(link) } : {}), ...(cleanTag(tag) ? { tag: cleanTag(tag) } : {}),
      // quiet: a replacement that does not buzz again; clear (with a tag): take that notification off the phone
      // app (AN2-4): the hub app the push is about, so the phone files it under that app's own channel (kids can mute Games and keep Chores)
      ...(/^[a-z0-9]{1,20}$/.test(String(app || "")) ? { app: String(app) } : {}),
      // urgency (AN-3): the phone picks its Urgent / Normal / Quiet channel from it; absent = normal (older callers, digests)
      ...(["urgent", "normal", "low"].includes(urgency) ? { urgency } : {}),
      ...(quiet === true ? { quiet: "1" } : {}), ...(clear === true && cleanTag(tag) ? { clear: "1" } : {}) };
    for (const t of targets) {
      try {
        const r = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`, {
          method: "POST", headers: { Authorization: `Bearer ${at}`, "Content-Type": "application/json" },
          body: JSON.stringify({ message: { token: t.token, data, android: { priority: "HIGH" } } }),
          signal: AbortSignal.timeout(15000),
        });
        if (r.ok) { sent++; continue; }
        const j = await r.json().catch(() => ({}));
        const code = j.error && (j.error.status || "");
        if (r.status === 404 || code === "NOT_FOUND" || code === "UNREGISTERED") { unregister(t.email, t.token); removed++; } else failed++;
      } catch { failed++; }
    }
    if (sent > 0) sends.push(now());
    return { status: 200, sent, failed, removed };
  }

  return { dataDir, register, unregister, count, send, status, tokenOk, callerToken, _read: read };
}

module.exports = { createPush, push: createPush };
