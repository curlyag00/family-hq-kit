/* B.5: the inbox. A fake Remodel receives the "Add" calls; the runner's reports are validated before anything is stored. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubinbox-"));
const dir = path.join(tmp, "data");
process.env.INBOX_DIR = dir;
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "nokey.json");          // no calendar key: that feature stays off here

// ---- a fake Remodel
const seen = [];
let remodelDown = false, remodelReply = { status: 201, body: { id: "PAY-07" } };
const remodel = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push({ method: req.method, url: req.url, email: req.headers["cf-access-authenticated-user-email"], body: body ? JSON.parse(body) : null });
    if (remodelDown) return req.destroy();
    res.writeHead(remodelReply.status, { "content-type": "application/json" }).end(JSON.stringify(remodelReply.body));
  });
});

const { createInbox, cleanItem } = require("../src/inbox");
let remodelUrl, hub, base, clock = Date.parse("2026-10-24T12:00:00Z");
const mk = (extra = {}) => createInbox({ dir: fs.mkdtempSync(path.join(tmp, "s-")), now: () => clock, apps: () => [{ key: "remodel", name: "Remodel", target: remodelUrl }], ...extra });

test.before(async () => {
  await new Promise((r) => remodel.listen(0, "127.0.0.1", r));
  remodelUrl = `http://127.0.0.1:${remodel.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "remodel", name: "Remodel", target: remodelUrl, private: false });
  require("../src/inbox").inbox.runnerToken();        // the hub's own instance makes its token file on first use
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); remodel.close(); });

const inv = (n, amount, extra = {}) => ({ kind: "remodel_invoice", source_key: `msg${String(n).padStart(8, "0")}`, from: "quickbooks@notification.intuit.example", subject: `Invoice ${n}`, date: "2026-10-22", view_url: "https://mail.google.com/mail/u/0/#all/abc123", data: { invoice_no: String(n), amount }, ...extra });

test("validation: each kind keeps only what it understands; anything odd is dropped, never trusted", () => {
  const ok = cleanItem(inv(45367, 2287.5));
  assert.deepStrictEqual([ok.kind, ok.data, ok.topic, ok.date], ["remodel_invoice", { invoice_no: "45367", amount_cents: 228750 }, "invoice:45367", "2026-10-22"]);
  assert.strictEqual(cleanItem(inv(1, "abc")).data.amount_cents, null, "a bad amount is kept as unknown, not zero");
  assert.strictEqual(cleanItem(inv(2, -5)).data.amount_cents, null);
  assert.strictEqual(cleanItem(inv(3, 99999999)).data.amount_cents, null);
  for (const bad of [null, "x", {}, { ...inv(4, 1), kind: "wire_money" }, { ...inv(5, 1), source_key: "../etc" }, { ...inv(6, 1), source_key: "ab" }, { ...inv(7, 1), data: { invoice_no: "<script>" } }, { ...inv(8, 1), data: { invoice_no: "" } }])
    assert.strictEqual(cleanItem(bad), null, JSON.stringify(bad).slice(0, 60));
  assert.strictEqual(cleanItem({ ...inv(9, 1), view_url: "https://evil.example/x" }).view_url, null, "only Gmail links");
  assert.strictEqual(cleanItem({ ...inv(10, 1), view_url: "javascript:alert(1)" }).view_url, null);
  assert.strictEqual(cleanItem({ ...inv(11, 1), date: "2026-02-30" }).date, null);
  assert.strictEqual(cleanItem({ ...inv(12, 1), subject: "<b>Hi</b>\n\tthere" }).subject, "b Hi /b there", "markup characters and control characters are stripped");
  const sub = cleanItem({ kind: "subscription", source_key: "sub00001", data: { name: "Netflix", amount: 15.49, cycle: "monthly", next_renewal: "2026-11-03", card: "Chase 4411" } });
  assert.deepStrictEqual(sub.data, { name: "Netflix", amount: 15.49, cycle: "monthly", next_renewal: "2026-11-03", card: "Chase 4411" });
  assert.strictEqual(cleanItem({ kind: "subscription", source_key: "sub00002", data: { name: "X", cycle: "daily", next_renewal: "soon" } }).data.cycle, null);
  assert.strictEqual(cleanItem({ kind: "subscription", source_key: "sub00003", data: { name: "" } }), null);
  const sch = cleanItem({ kind: "remodel_schedule", source_key: "sch00001", view_url: "https://mail.google.com/x/y", data: { filename: "ALEX PARKER.docx", attachments: ["ALEX PARKER.docx", "<x>"] } });
  assert.deepStrictEqual([sch.data.filename, sch.topic], ["ALEX PARKER.docx", "schedule:sch00001"]);
  const est = cleanItem({ kind: "remodel_estimate", source_key: "est00001", data: { estimate_no: "0010119", amount: 58735.5 } });
  assert.strictEqual(est.topic, "estimate:0010119:5873550", "a revised amount is a new suggestion");
});

test("scans: nothing is due until asked, a claim looks back 21 days, only one runs at a time, a manual scan jumps the queue", () => {
  const ib = mk();
  const a = ib.claim().scan;
  assert.ok(a && /^[0-9a-f]{16}$/.test(a.id));
  assert.strictEqual(a.since, "2026-10-03", "first run: 21 days back");
  assert.strictEqual(ib.claim().scan, null, "one at a time");
  clock += 31 * 60e3;
  assert.ok(ib.claim().scan, "a claim that never reported back goes stale after 30 minutes");
  const st = ib._read();
  st.scan.in_progress = null; st.scan.next_after = new Date(clock + 6 * 3600e3).toISOString(); ib._write(st);
  assert.strictEqual(ib.claim().scan, null, "not due for six more hours");
  ib.scanNow();
  assert.ok(ib.claim().scan, "scan now");
  assert.strictEqual(ib.status().manual, false, "the request is consumed by the claim");
});

test("results: wrong scan id refused; a failure retries in an hour and keeps the error; success schedules the next scan and looks back from the last good one", () => {
  const ib = mk();
  const { scan } = ib.claim();
  assert.strictEqual(ib.results({ scan_id: "nope", items: [] }).status, 409);
  const bad = ib.results({ scan_id: scan.id, error: "Gmail is not connected <b>" });
  assert.deepStrictEqual([bad.ok, bad.error], [true, true]);
  assert.strictEqual(ib.status().last_error, "Gmail is not connected b", "stored as plain text");
  assert.strictEqual(ib.claim().scan, null, "not before the hour is up");
  clock += 61 * 60e3;
  const second = ib.claim().scan;
  assert.ok(second);
  const ok = ib.results({ scan_id: second.id, items: [inv(45366, 10533.75), inv(45367, 2287.5), inv(45367, 2287.5), { kind: "nope" }] });
  assert.deepStrictEqual([ok.ok, ok.stored], [true, 2], "the duplicate and the unknown kind are dropped");
  assert.strictEqual(ib.status().last_error, null);
  clock += 13 * 3600e3;
  const third = ib.claim().scan;
  assert.strictEqual(third.since, "2026-10-22", "looks back from the last good scan, minus two days");
  const again = ib.results({ scan_id: third.id, items: [inv(45367, 2287.5), inv(45368, 100)] });
  assert.strictEqual(again.stored, 1, "an invoice already seen is never suggested twice");
  assert.strictEqual(ib.list().pending.length, 3);
});

test("results: at most 25 items a scan; a dismissed suggestion is never suggested again", () => {
  const ib = mk();
  const { scan } = ib.claim();
  const many = Array.from({ length: 40 }, (_, i) => inv(50000 + i, 10));
  assert.strictEqual(ib.results({ scan_id: scan.id, items: many }).stored, 25);
  const first = ib.list().pending[0];
  assert.strictEqual(ib.dismiss(first.id, "alex@x").status, 200);
  assert.strictEqual(ib.dismiss(first.id).status, 404, "already dismissed");
  clock += 13 * 3600e3;
  const s2 = ib.claim().scan;
  assert.strictEqual(ib.results({ scan_id: s2.id, items: many.slice(0, 5) }).stored, 0);
  assert.strictEqual(ib.list().recent[0].state, "dismissed");
  assert.strictEqual(ib.restore(first.id).status, 200);
  assert.strictEqual(ib.list().pending.length, 25);
});

test("the runner's token: made on first use, long, stable, and compared exactly", () => {
  const d = fs.mkdtempSync(path.join(tmp, "tok-"));
  const ib = mk({ dir: d });
  const t = ib.runnerToken();
  assert.match(t, /^[0-9a-f]{64}$/);
  assert.strictEqual(ib.runnerToken(), t);
  assert.ok(ib.tokenOk(t) && ib.tokenOk(` ${t}\n`));
  for (const bad of [null, "", "x", t.slice(0, -1), t + "0", t.replace(/./, "z")]) assert.ok(!ib.tokenOk(bad));
  const f = path.join(d, "inbox-runner-token.txt");
  if (process.platform !== "win32") assert.strictEqual(fs.statSync(f).mode & 0o077, 0, "not readable by others");
});

test("Today items: an invoice can be added or dismissed, a link-only kind has a link and a Done tick; at most 8", () => {
  const ib = mk();
  const { scan } = ib.claim();
  ib.results({ scan_id: scan.id, items: [inv(45367, 2287.5), cleanRaw("remodel_schedule", "sch00001", { filename: "ALEX PARKER.docx" }), cleanRaw("subscription", "sub00001", { name: "Netflix", amount: 15.49, cycle: "monthly" }), inv(45368, null)] });
  const items = ib.todayItems("2026-10-24");
  const byTitle = (t) => items.find((i) => i.title.startsWith(t));
  const a = byTitle("Lee's invoice 45367");
  assert.deepStrictEqual(a.actions.map((x) => x.label), ["Add", "Dismiss"]);
  assert.match(a.actions[0].path, /^\/_hub\/inbox\/[0-9a-f]{12}\/apply$/);
  assert.match(a.actions[0].undo.path, /\/unapply$/);
  assert.deepStrictEqual([a.due, a.external, a.link], ["2026-10-24", true, "https://mail.google.com/mail/u/0/#all/abc123"]);
  const noAmount = byTitle("Lee's invoice 45368");
  assert.deepStrictEqual(noAmount.actions.map((x) => x.label), ["Done"], "no amount: nothing to add by hand-off, just a pointer to the email");
  const s = byTitle("Lee's sent a schedule");
  assert.deepStrictEqual(s.actions.map((x) => x.label), ["Done"]);
  assert.match(s.detail, /Import schedule/);
  const sub = byTitle("Netflix");
  assert.strictEqual(sub.external, false);
  assert.match(sub.link, /^\/ledger\/#\/subscriptions\?add=/);
  assert.deepStrictEqual(JSON.parse(decodeURIComponent(sub.link.split("add=")[1])), { name: "Netflix", amount: 15.49, cycle: "monthly", next_renewal: null, card: null });
  const lots = mk();
  const sc = lots.claim().scan;
  lots.results({ scan_id: sc.id, items: Array.from({ length: 20 }, (_, i) => inv(60000 + i, 1)) });
  assert.strictEqual(lots.todayItems("2026-10-24").length, 8);
});
function cleanRaw(kind, key, data) { return { kind, source_key: key, view_url: "https://mail.google.com/mail/u/0/#all/zzz999", date: "2026-10-22", data }; }

test("Add: builds the Remodel request itself from the stored suggestion, as Alex; undo deletes what it made", async () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [inv(45367, 2287.5)] });
  const id = ib.list().pending[0].id;
  seen.length = 0;
  const r = await ib.apply(id, "alex@example.com");
  assert.deepStrictEqual([r.status, r.ref], [200, "PAY-07"]);
  assert.deepStrictEqual(seen[0].method + " " + seen[0].url, "POST /api/payments");
  assert.strictEqual(seen[0].email, "alex@example.com");
  assert.deepStrictEqual([seen[0].body.payee, seen[0].body.ref, seen[0].body.amount_cents, seen[0].body.status, seen[0].body.paid_on], ["Lee's", "Invoice 45367", 228750, "pending", null]);
  assert.match(seen[0].body.notes, /check the PDF/);
  assert.strictEqual(ib.list().pending.length, 0);
  assert.strictEqual((await ib.apply(id, "alex@example.com")).status, 409, "no double add");
  seen.length = 0;
  assert.strictEqual((await ib.unapply(id, "alex@example.com")).status, 200);
  assert.strictEqual(seen[0].method + " " + seen[0].url, "DELETE /api/payments/PAY-07");
  assert.strictEqual(ib.list().pending.length, 1, "back to pending");
});

test("Undo of an item added before undo_call was stored still deletes what it made (the call is worked out again from the kind)", async () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [inv(45390, 100)] });
  const id = ib.list().pending[0].id;
  await ib.apply(id, "alex@example.com");
  const st = ib._read(); const it = st.items.find((i) => i.id === id);
  delete it.undo_call; ib._write(st);                       // what an item applied by the older version looks like
  seen.length = 0;
  assert.strictEqual((await ib.unapply(id, "alex@example.com")).status, 200);
  assert.strictEqual(seen[0].method + " " + seen[0].url, "DELETE /api/payments/PAY-07");
});

test("Add: a Remodel that refuses or is down changes nothing; link-only kinds cannot be added", async () => {
  const ib = mk();
  ib.results({ scan_id: ib.claim().scan.id, items: [inv(45367, 2287.5), cleanRaw("remodel_schedule", "sch00001", {}), inv(45368, null)] });
  const [a, b, c] = ib.list().pending.map((p) => p.id);
  remodelReply = { status: 400, body: { error: "amount_cents: a number" } };
  const refused = await ib.apply(a, "d@x");
  assert.deepStrictEqual([refused.status, /amount_cents/.test(refused.error)], [502, true]);
  assert.strictEqual(ib.list().pending.length, 3);
  remodelReply = { status: 201, body: { id: "PAY-08" } };
  remodelDown = true;
  assert.strictEqual((await ib.apply(a, "d@x")).status, 503);
  remodelDown = false;
  assert.strictEqual(ib.list().pending.length, 3);
  assert.strictEqual((await ib.apply(b, "d@x")).status, 400);
  assert.strictEqual((await ib.apply(c, "d@x")).status, 400, "no amount means nothing to add");
  remodelReply = { status: 201, body: { id: "PAY-07" } };
  assert.strictEqual((await ib.apply("0123456789ab", "d@x")).status, 404);
  assert.strictEqual((await ib.unapply(a, "d@x")).status, 404);
});

// ---- through the real hub
const ALEX = { "Cf-Access-Authenticated-User-Email": "alex@example.com" };
const SAM = { "Cf-Access-Authenticated-User-Email": "sam@example.com" };
const post = (url, data = {}, headers = {}) => fetch(base + url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(data) });

test("hub: the runner's doors need its token; Alex's doors need Alex", async () => {
  assert.strictEqual((await post("/_hub/inbox/runner/claim")).status, 401);
  assert.strictEqual((await post("/_hub/inbox/runner/claim", {}, { "X-Runner-Token": "x".repeat(64) })).status, 401);
  assert.strictEqual((await post("/_hub/inbox/runner/results", { scan_id: "x" }, ALEX)).status, 401, "Alex's own login is not the runner's token");
  for (const [m, u] of [["GET", "/_hub/inbox"], ["GET", "/_hub/inbox/status"], ["POST", "/_hub/inbox/scan-now"], ["POST", "/_hub/inbox/0123456789ab/apply"], ["POST", "/_hub/inbox/0123456789ab/dismiss"]]) {
    for (const who of [{}, SAM, { "Cf-Access-Authenticated-User-Email": "kid@example.com" }]) {
      const r = await fetch(base + u, { method: m, headers: { "Content-Type": "application/json", ...who }, body: m === "POST" ? "{}" : undefined });
      assert.strictEqual(r.status, 403, `${m} ${u} as ${Object.values(who)[0] || "nobody"}`);
    }
  }
  assert.strictEqual((await post("/_hub/inbox/0123456789ab/apply", {}, { ...ALEX, Origin: "https://evil.example" })).status, 403, "another site's page cannot press Add");
  assert.strictEqual((await post("/_hub/inbox/not-an-id/apply", {}, ALEX)).status, 400);
  assert.strictEqual((await post("/_hub/inbox/0123456789ab/apply", {}, ALEX)).status, 404);
});

test("hub: a full round trip through HTTP, and the suggestions are on Alex's Today only", async () => {
  const tok = fs.readFileSync(path.join(dir, "inbox-runner-token.txt"), "utf8").trim();
  const R = { "X-Runner-Token": tok };
  assert.strictEqual((await (await post("/_hub/inbox/scan-now", {}, ALEX)).json()).ok, true);
  const claim = await (await post("/_hub/inbox/runner/claim", {}, R)).json();
  assert.ok(claim.scan && claim.scan.since);
  assert.strictEqual((await (await post("/_hub/inbox/runner/claim", {}, R)).json()).scan, null);
  assert.strictEqual((await post("/_hub/inbox/runner/results", { scan_id: "wrong", items: [] }, R)).status, 409);
  const stored = await (await post("/_hub/inbox/runner/results", { scan_id: claim.scan.id, items: [inv(45367, 2287.5), cleanRaw("subscription", "sub00009", { name: "Hulu", amount: 12.99, cycle: "monthly" })] }, R)).json();
  assert.strictEqual(stored.stored, 2);
  const list = await (await fetch(`${base}/_hub/inbox`, { headers: ALEX })).json();
  assert.deepStrictEqual(list.pending.map((p) => p.mode).sort(), ["apply", "open"]);
  const status = await (await fetch(`${base}/_hub/inbox/status`, { headers: ALEX })).json();
  assert.deepStrictEqual([status.never, status.last_found, status.last_error], [false, 2, null]);
  const todayAlex = await (await fetch(`${base}/_hub/today`, { headers: ALEX })).json();
  const titles = [...todayAlex.today, ...todayAlex.week, ...todayAlex.overdue].map((i) => i.title);
  assert.ok(titles.includes("Lee's invoice 45367: $2,287.50") && titles.includes("Hulu: $12.99 monthly"), titles.join("|"));
  const todaySam = await (await fetch(`${base}/_hub/today`, { headers: SAM })).json();
  assert.ok(![...todaySam.today, ...todaySam.week].some((i) => /invoice|Hulu/.test(i.title)), "Sam does not see Alex's mail");
  // press Add through the hub: the fake Remodel gets the call as Alex
  seen.length = 0;
  const id = list.pending.find((p) => p.mode === "apply").id;
  const added = await (await post(`/_hub/inbox/${id}/apply`, {}, ALEX)).json();
  assert.deepStrictEqual([added.id, added.ref], [id, "PAY-07"]);
  assert.strictEqual(seen[0].email, "alex@example.com");
  assert.strictEqual((await post(`/_hub/inbox/${id}/unapply`, {}, ALEX)).status, 200);
  const hulu = list.pending.find((p) => p.mode === "open").id;
  assert.strictEqual((await post(`/_hub/inbox/${hulu}/dismiss`, {}, ALEX)).status, 200);
  assert.strictEqual((await post(`/_hub/inbox/${hulu}/restore`, {}, ALEX)).status, 200);
});
