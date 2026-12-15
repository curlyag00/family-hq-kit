// Alex picks who gets which alert (2026-12-02, src/alertroutes.js): the grid, its defaults, delivery through notify, and every caller's kind.
process.env.HUB_PUSH = "off";
const fs = require("fs");
const os = require("os");
const path = require("path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alertroutes-"));
process.env.PUSH_DATA_DIR = dir;           // never the real data\ folder
process.env.CALENDAR_KEY_FILE = path.join(dir, "no-key.json");
const test = require("node:test");
const assert = require("node:assert");
const { createRoutes, KINDS } = require("../src/alertroutes");
const { createNotify } = require("../src/notify");

// ---------------------------------------------------------------- unit: routes + notify with fake people
const FDAN = "alex@x.test", FMAR = "sam@x.test", FKID = "kid@x.test";
const PEOPLE = [{ email: FDAN, name: "Alex", private: true }, { email: FMAR, name: "Sam" }, { email: FKID, name: "Kid", kid: true }];
const at = (hhmm) => Date.parse(`2026-07-15T${hhmm}:00-05:00`);
function setup(t0 = at("12:00")) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "routes-"));
  const sent = [];
  const pushes = { send: async (o) => { sent.push(o); return { status: 200, sent: [].concat(o.to).length, failed: 0, removed: 0 }; } };
  const clock = { t: t0 };
  const routes = createRoutes({ dataDir: d, people: () => PEOPLE });
  const n = createNotify({ pushes, dataDir: d, now: () => clock.t,
    route: (kind, to) => { const r = routes.recipients(kind, to); return r ? { to: r, app: KINDS.find((k) => k.key === kind).app } : null; } });
  return { routes, n, sent, clock };
}

test("defaults reproduce today's recipients exactly: the caller's own `to`, or Alex when it named nobody", async () => {
  const { routes, n, sent } = setup();
  for (const k of KINDS) assert.deepEqual(routes.recipients(k.key, [FDAN]), [FDAN], k.key);
  assert.deepEqual(routes.recipients("ups", []), [FDAN]);
  assert.equal(routes.recipients("not-a-kind", [FDAN]), null, "an unknown kind changes nothing");
  await n.send({ to: FDAN, title: "UPS on battery", kind: "ups", urgency: "urgent" });
  await n.send({ to: FDAN, title: "Unknown kind", kind: "nope" });
  assert.deepEqual(sent.map((s) => s.to), [[FDAN], [FDAN]]);
  assert.ok(routes.grid().kinds.every((k) => k.to.length === 1 && k.to[0] === FDAN && !k.changed));
});

test("a kind turned on for Sam reaches her too; turned off for Alex reaches only her", async () => {
  const { routes, n, sent } = setup();
  assert.equal(routes.set({ kind: "deals", email: FMAR, on: true }).ok, true);
  await n.send({ to: FDAN, title: "Price drop", kind: "deals", app: "deals" });
  assert.deepEqual(sent[0].to.sort(), [FDAN, FMAR].sort());
  routes.set({ kind: "deals", email: FDAN, on: false });
  await n.send({ to: FDAN, title: "Price drop 2", kind: "deals", app: "deals" });
  assert.deepEqual(sent[1].to, [FMAR]);
  await n.send({ to: FDAN, title: "Other kind", kind: "trips-price" });
  assert.deepEqual(sent[2].to, [FDAN], "other kinds untouched");
});

test("a kind can never end up with nobody; strangers and unknown kinds are refused; back to Alex only forgets the row", () => {
  const { routes } = setup();
  assert.equal(routes.set({ kind: "ups", email: FDAN, on: false }).status, 400);
  assert.equal(routes.set({ kind: "ups", email: "stranger@x.test", on: true }).status, 400);
  assert.equal(routes.set({ kind: "nope", email: FMAR, on: true }).status, 400);
  assert.equal(routes.set({ kind: "ups", email: FMAR }).status, 400, "on must be true or false");
  routes.set({ kind: "ups", email: FMAR, on: true });
  assert.equal(routes.grid().kinds.find((k) => k.key === "ups").changed, true);
  routes.set({ kind: "ups", email: FMAR, on: false });
  assert.equal(routes.grid().kinds.find((k) => k.key === "ups").changed, false);
});

test("someone who left the household drops out of a row; an emptied row falls back to the default", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "routes-left-"));
  let people = PEOPLE;
  const routes = createRoutes({ dataDir: d, people: () => people });
  routes.set({ kind: "tech", email: FKID, on: true });
  routes.set({ kind: "tech", email: FDAN, on: false });
  assert.deepEqual(routes.recipients("tech", [FDAN]), [FKID]);
  people = PEOPLE.filter((p) => p.email !== FKID);
  assert.deepEqual(routes.recipients("tech", [FDAN]), [FDAN]);
});

test("quiet hours and urgency still apply per person", async () => {
  const { routes, n, sent, clock } = setup(at("23:30"));
  routes.set({ kind: "deals", email: FMAR, on: true });
  n.setSettings(FMAR, { quiet: { on: false } }, new Set());
  const r = await n.send({ to: FDAN, title: "Night deal", kind: "deals", urgency: "normal" });
  assert.deepEqual(sent.map((s) => s.to), [[FMAR]], "Sam has no quiet hours, Alex's are on");
  assert.equal(r.held, 1);
  await n.send({ to: FDAN, title: "Urgent", kind: "deals", urgency: "urgent" });
  assert.deepEqual(sent[1].to.sort(), [FDAN, FMAR].sort(), "urgent goes to both now");
  clock.t = at("12:00") + 86400e3; await n.flush();
  assert.ok(sent.some((s) => s.title === "Night deal" && [].concat(s.to)[0] === FDAN), "Alex's held one arrives after his quiet time");
});

test("a person can mute a kind Alex gave them (off or summary), but not one they do not get", async () => {
  const { routes, n, sent } = setup();
  routes.set({ kind: "deals", email: FMAR, on: true });
  const mine = (e) => new Set(routes.kindsFor(e).map((k) => k.key));
  n.setSettings(FMAR, { kinds: { deals: "off", ups: "off" } }, new Set(), mine(FMAR));
  assert.deepEqual(n.settings(FMAR).kinds, { deals: "off" }, "ups is not hers to mute");
  const r = await n.send({ to: FDAN, title: "Deal", kind: "deals", app: "deals" });
  assert.deepEqual(sent[0].to, [FDAN]); assert.equal(r.muted, 1);
  await n.send({ to: FDAN, title: "Urgent deal", kind: "deals", urgency: "urgent" });
  assert.deepEqual(sent[1].to.sort(), [FDAN, FMAR].sort(), "urgent still buzzes, as for any app");
  n.setSettings(FMAR, { kinds: { deals: "summary" } }, new Set(), mine(FMAR));
  const h = await n.send({ to: FDAN, title: "Deal 3", kind: "deals" });
  assert.equal(h.held, 1);
  // the kind's app is used for the app mute when the caller gave none
  n.setSettings(FDAN, { apps: { tech: "off" } }, new Set(["tech"]), mine(FDAN));
  const t = await n.send({ to: FDAN, title: "Disk warm", kind: "drive-heat" });
  assert.equal(t.muted, 1);
});

// ---------------------------------------------------------------- the real hub routes
const ALEX = "alex@example.com", SAM = "sam@example.com", KID = "zoe@example.com";
const { app, pushes, routes } = require("../src/server");
let srv, base;
test.before(async () => { srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
const call = (url, email, method = "GET", body, extra = {}) => fetch(base + url, { method, headers: { ...(email ? { "Cf-Access-Authenticated-User-Email": email } : {}), "Content-Type": "application/json", ...extra }, body: body ? JSON.stringify(body) : undefined });

test("only Alex sees or changes the grid (403 for Sam, a kid, strangers, signed out, another site)", async () => {
  for (const who of [null, SAM, KID, "stranger@evil.example"]) {
    assert.equal((await call("/_hub/notify/routes", who)).status, 403, String(who));
    assert.equal((await call("/_hub/notify/routes", who, "PUT", { kind: "ups", email: SAM, on: true })).status, 403, String(who));
  }
  assert.equal((await call("/_hub/notify/routes", ALEX, "PUT", { kind: "ups", email: SAM, on: true }, { Origin: "https://evil.example" })).status, 403);
  const g = await (await call("/_hub/notify/routes", ALEX)).json();
  assert.deepEqual(g.people.map((p) => p.name).slice(0, 2), ["Alex", "Sam"]);
  assert.ok(!g.people.some((p) => /brother/i.test(p.name)), "extended family is never in the grid");
  assert.ok(g.kinds.every((k) => k.to.length === 1 && k.to[0] === ALEX), "default: Alex only");
});

test("Alex turns a kind on for Sam: push/send with that kind reaches her; her settings list it and she can mute it", async () => {
  const r = await call("/_hub/notify/routes", ALEX, "PUT", { kind: "trips-price", email: SAM, on: true });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).kinds.find((k) => k.key === "trips-price").to.sort(), [ALEX, SAM].sort());
  const seen = [];
  const orig = pushes.send;
  pushes.send = async (o) => { seen.push(o); return { status: 200, sent: [].concat(o.to).length, failed: 0, removed: 0 }; };
  try {
    const s = await fetch(base + "/_hub/push/send", { method: "POST", headers: { "Content-Type": "application/json", "X-Push-Token": pushes.callerToken() },
      body: JSON.stringify({ to: ALEX, title: "Stay price dropped", kind: "trips-price", app: "trips", urgency: "urgent" }) });
    assert.equal(s.status, 200);
    assert.deepEqual([].concat(seen[0].to).sort(), [ALEX, SAM].sort());
    const ms = await (await call("/_hub/notify/settings", SAM)).json();
    assert.deepEqual(ms.kinds.map((k) => k.key), ["trips-price"]);
    const ks = await (await call("/_hub/notify/settings", KID)).json();
    assert.deepEqual(ks.kinds, [], "a kid gets no alert kinds by default");
    const put = await (await call("/_hub/notify/settings", SAM, "PUT", { kinds: { "trips-price": "off", ups: "off" } })).json();
    assert.equal(put.kinds.find((k) => k.key === "trips-price").mode, "off");
  } finally { pushes.send = orig; routes.set({ kind: "trips-price", email: SAM, on: false }); }
});

test("the notifications page has the grid section for Alex", async () => {
  const html = await (await fetch(`${base}/notifications/`)).text();
  assert.match(html, /Who gets which alert/);
  assert.match(html, /_hub\/notify\/routes/);
});

// ---------------------------------------------------------------- every caller that used to push "to Alex" names a known kind
const ROOT = path.join(__dirname, "..", "..");
const CALLERS = [
  ["Aquarium/src/server.js", /kind: "aquarium-danger"/],
  ["Vehicles/src/server.js", /kind: "vehicle-recall"/],
  ["Deals/src/notify.js", /kind: "deals"/],
  ["Trips/runner/runner.js", /kind: "trips-price"/],
  ["Games/src/party.js", /kind: "party-guest"/],
  ["Games/src/notify.js", /kind: "puzzle-writer"/],
  ["lawn-app/notify.js", /kind: 'turf-plan'/],
  ["Picks/picks/app.py", /kind="picks"/],
  ["Picks-Core/src/picks_core/jobs.py", /kind="picks-refresh"/],
  ["Picks-Sports/picks_sports/runner.py", /kind="tech"/],
  ["scripts/health-collect.ps1", /-Kind tech\b/],
  ["scripts/ups-watch.ps1", /-Kind ups\b/],
  ["scripts/updates/auto-update.ps1", /-Kind tech\b/],
  ["scripts/ops/drive-heat-watch.ps1", /-Kind 'drive-heat'/],
  ["scripts/ops/immich-guard.ps1", /-Kind tech\b/],
  ["scripts/auto-pull-kiosk.ps1", /-Kind tech\b/],
  ["Hub/src/pushdoor.js", /: "home-assistant"/],
  ["SmartHome/src/storm.js", /kind: "storm"/],
  ["ParkDay/src/recorder.js", /kind: "park-feed"/],
  ["Hub/src/pushdoor.js", /HA_KINDS = \["home-assistant", "laundry", "fridge"\]/],
];
for (const [file, re] of CALLERS.filter(([f]) => fs.existsSync(path.join(ROOT, f)) && f !== "scripts/health-collect.ps1")) {   // the kit carries only the sample apps, and its own health-collect.ps1 sends no alerts
  test(`caller ${file} sends a known alert kind`, () => {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    const m = re.exec(src);
    assert.ok(m, `${file} should send ${re}`);
    const kind = /["']([a-z-]+)["']|-Kind ([a-z-]+)/.exec(m[0]);
    assert.ok(KINDS.some((k) => k.key === (kind[1] || kind[2])), `${m[0]} is in KINDS`);
  });
}
test("every kind has at least one caller", { skip: "the kit carries only the sample apps, so most callers are not here" }, () => {
  const all = CALLERS.map(([f]) => fs.readFileSync(path.join(ROOT, f), "utf8")).join("\n");
  for (const k of KINDS) assert.ok(all.includes(`"${k.key}"`) || all.includes(`'${k.key}'`) || new RegExp(`-Kind ${k.key}\\b`).test(all), k.key);
});
