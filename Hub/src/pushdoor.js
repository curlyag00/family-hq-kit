/*
 * pushdoor.js - the narrow door Home Assistant uses to push to Alex's phone (roadmap AP.1d, 2026-10-30).
 *
 * HA is a Hyper-V VM at 10.20.4.59 and the hub itself listens on 127.0.0.1 only, so HA gets its own tiny listener, built like
 * Smart Home's ingest listener (:8820): its own port, Windows Firewall admitting only 10.20.4.59, a shared secret in a file,
 * POST only, nothing else answers. The firewall rule for node.exe overrides a port rule, so the sender address is checked here too.
 *
 *   POST /push   header X-Push-Door-Secret, body { title, body, link, tag, kind }   (HA cannot name anyone: it may only pick an alert
 *   KIND from HA_KINDS, "home-assistant" otherwise, which goes to whoever Alex ticked for it on /notifications/, Alex by default;
 *   src/alertroutes.js, 2026-12-02. "laundry" added 2026-12-11 so washer / dryer done can go to the family on its own;
 *   "fridge" 2026-12-14, LG's "door is open" alert, to the family too.)
 *
 * It answers 200 only when a phone was reached; anything else (no phone, not configured, Google error, hourly cap) is a non-200
 * so HA can fall back to its own companion-app push for that one alert.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");

const HA_KINDS = ["home-assistant", "laundry", "fridge"];   // the only alert kinds Home Assistant may pick

function createDoor({ pushes, dataDir, to = "alex@example.com", senders = (process.env.PUSH_DOOR_SENDERS || "10.20.4.59,127.0.0.1,::1") } = {}) {
  const allowed = new Set(String(senders).split(",").map((s) => s.trim()).filter(Boolean));
  const secretFile = path.join(dataDir, "door-secret.txt");
  function secret() {
    try { const t = fs.readFileSync(secretFile, "utf8").trim(); if (/^[0-9a-f]{64}$/.test(t)) return t; } catch { /* make one */ }
    fs.mkdirSync(dataDir, { recursive: true });
    const t = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(secretFile, t + "\n");
    return t;
  }
  const secretOk = (got) => {
    const a = Buffer.from(String(got || "")), b = Buffer.from(secret());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  secret(); // made at start, so deploy\ha-push-secret.ps1 can hand it to Home Assistant

  const door = express();
  door.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });   // Express 5 leaves req.body undefined when nothing is parsed; 4 gave {}
  door.disable("x-powered-by");
  door.use((req, res, next) => (allowed.has(String(req.socket.remoteAddress || "").replace(/^::ffff:/, "")) ? next() : res.status(403).json({ error: "no" })));
  door.post("/push", express.json({ limit: "4kb" }), async (req, res) => {
    if (!secretOk(req.get("X-Push-Door-Secret"))) return res.status(403).json({ error: "no" });
    const b = req.body || {};
    const kind = HA_KINDS.includes(b.kind) ? b.kind : "home-assistant";
    const r = await pushes.send({ to, title: b.title, body: b.body, link: b.link, tag: b.tag, urgency: b.urgency, app: b.app, quiet: b.quiet === true, clear: b.clear === true, kind, source: "home-assistant" });
    if (r.status === 200 && r.sent > 0) return res.json({ ok: true, sent: r.sent });
    if (r.status === 200 && (r.held > 0 || r.muted > 0)) return res.json({ ok: true, sent: 0, held: r.held || 0, muted: r.muted || 0 });   // kept quiet on purpose: HA must not fall back and buzz
    res.status(r.status === 200 ? 502 : r.status).json({ ok: false, error: r.error || r.skipped || "nothing sent" });
  });
  door.use((req, res) => res.status(404).end());
  door.use((err, req, res, next) => res.status(err.status === 413 ? 413 : 400).json({ error: "bad request" }));
  return door;
}

module.exports = { createDoor, HA_KINDS };
