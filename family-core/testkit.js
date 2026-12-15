/*
 * testkit.js - what every app's test suite re-writes: a temp data folder, a temp people file (Alex, Sam and three kids), and a tiny
 * HTTP client that sends the Cloudflare Access email header the hub forwards. Same shape as Chores/test/helpers.js.
 *
 *   const kit = require("../../family-core/testkit");
 *   const t = kit.setup({ dataEnv: "CHORES_DATA_DIR" });        // BEFORE requiring ../src/server (it sets the environment the server reads at load)
 *   const { app } = require("../src/server");
 *   const c = kit.client(app);  test.before(() => c.start());  test.after(() => c.stop());
 *   (await c.as("zoe").post("/api/jobs/1/take")).status
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const EMAILS = {
  alex: "alex@example.com", sam: "sam@example.com",
  zoe: "zoe@example.com", max: "max@example.com", lily: "lily@example.com",
  stranger: "nobody@example.com",
};
const PEOPLE = [
  { email: EMAILS.alex, name: "Alex", level: "private" },
  { email: EMAILS.sam, name: "Sam", level: "adult" },
  { email: EMAILS.zoe, name: "Zoe", level: "kid" },
  { email: EMAILS.max, name: "Max", level: "kid" },
  { email: EMAILS.lily, name: "Lily", level: "kid" },
];

function setup({ dataEnv, sharedFiles = ["family.css"], prefix = "app-test-", push = false, viewerMode = "live" } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(tmp, "data");
  if (dataEnv) process.env[dataEnv] = dataDir;
  process.env.SHARED_DIR = path.join(tmp, "shared");
  fs.mkdirSync(process.env.SHARED_DIR, { recursive: true });
  for (const f of sharedFiles) fs.writeFileSync(path.join(process.env.SHARED_DIR, f), "body{}");
  process.env.PEOPLE_FILE = path.join(tmp, "people.json");
  fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: PEOPLE }));
  if (!push) process.env.HUB_PUSH = "off";   // a test must never buzz a real phone
  // CR-9 (2026-12-14): throwaway signed-viewer keys and the live modes ("live": report, Grades / Tracks / Binder enforce), never the live viewer.json in access/.
  // The client below signs like the hub. An app that does not read the signature (most) is unaffected.
  require("../access/testviewer").pin({ mode: viewerMode });
  return { tmp, dataDir, peopleFile: process.env.PEOPLE_FILE };
}

function client(app) {
  const ctx = {};
  ctx.start = async () => {
    ctx.srv = app.listen(0);
    await new Promise((r) => ctx.srv.once("listening", r));
    ctx.base = `http://127.0.0.1:${ctx.srv.address().port}`;
  };
  ctx.stop = () => ctx.srv.close();
  // as("zoe").post(url, body) -> { status, body, text, headers }; as(null) sends no Access email; as(raw@email) sends that address.
  // The email is signed as the hub signs it (access\testviewer.js); forged(who) sends the plain email only, as any local program could.
  const sign = (email, forged) => (forged ? { "Cf-Access-Authenticated-User-Email": email } : require("../access/testviewer").pin().headers(email));
  const make = (who, forged) => {
    const call = async (method, url, body, extra = {}) => {
      const headers = { "Content-Type": "application/json", ...extra.headers };
      if (who) Object.assign(headers, sign(EMAILS[who] || who, forged));
      const isRaw = Buffer.isBuffer(body);
      const r = await fetch(ctx.base + url, { method, headers, body: body === undefined ? undefined : isRaw ? body : JSON.stringify(body) });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: r.status, body: json, text, headers: r.headers };
    };
    return {
      get: (u) => call("GET", u),
      post: (u, b) => call("POST", u, b || {}),
      put: (u, b) => call("PUT", u, b || {}),
      patch: (u, b) => call("PATCH", u, b || {}),
      del: (u) => call("DELETE", u),
      raw: (method, u, buf, type) => call(method, u, buf, { headers: { "Content-Type": type } }),
    };
  };
  ctx.as = (who) => make(who, false);
  ctx.forged = (who) => make(who, true);
  return ctx;
}

module.exports = { EMAILS, PEOPLE, setup, client };
