/* The tax documents tracker (2026-12-11): the checklist, matching an email to a form (anonymised fixtures), the weekly schedule,
   the "all arrived" push once only, and who may see it (Alex + Sam; kids and the extended family get 403). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubtaxes-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "nokey.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.TAXES_DIR = path.join(tmp, "taxes");
process.env.HUB_PUSH = "off";
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "mom@x.example", name: "Mom", level: "adult" }, { email: "kid@x.example", name: "Kid", level: "kid" }],
  extended: [{ email: "bro@y.example", name: "Bro" }],
}));

const { createTaxes, matchEmail, cleanEmail, nextMonday, taxYearFor, DEFAULT_FORMS } = require("../src/taxes");

let clock = Date.parse("2027-01-20T15:00:00Z");
const mk = (extra = {}) => createTaxes({ dir: fs.mkdtempSync(path.join(tmp, "s-")), now: () => clock, ...extra });
const form = (id, code, senders = [], state = "waiting") => ({ id, code, label: code, senders, state });
const mail = (o) => cleanEmail({ thread_id: "t" + Math.random().toString(16).slice(2, 12), from: "noreply@bank.example", subject: "", date: "2027-01-25", view_url: "https://mail.google.com/mail/u/0/#all/abc", snippet: "", ...o });
const FORMS = [
  form("a1", "1099-INT", ["bank.example"]), form("a2", "1099-INT", ["otherbank.example"]), form("b1", "1099-DIV", ["broker.example"]),
  form("c1", "1099-SA", ["hsa.example"]), form("c2", "5498-SA", ["hsa.example"]), form("d1", "W-2", []), form("d2", "W-2", []),
  form("e1", "charity", []), form("f1", "property", []), form("g1", "1098", ["mortgage.example"]),
];

test("matching: a form code from the sender the form names ticks that form only", () => {
  assert.deepStrictEqual(matchEmail(mail({ subject: "Your 2026 Form 1099-INT is ready" }), FORMS, 2026).forms, ["a1"]);
  assert.deepStrictEqual(matchEmail(mail({ from: "Other Bank <alerts@mail.otherbank.example>", subject: "Your 1099-INT is available" }), FORMS, 2026).forms, ["a2"], "a subdomain of the named sender counts");
  assert.deepStrictEqual(matchEmail(mail({ from: "x@hsa.example", subject: "Your 1099-SA tax form is now available" }), FORMS, 2026).forms, ["c1"], "1099-SA, not the 5498-SA from the same sender");
  assert.deepStrictEqual(matchEmail(mail({ from: "x@hsa.example", date: "2027-05-20", subject: "Form 5498-SA is ready to view" }), FORMS, 2026).forms, ["c2"]);
  assert.deepStrictEqual(matchEmail(mail({ from: "x@mortgage.example", subject: "Your 1098 mortgage interest statement is available" }), FORMS, 2026).forms, ["g1"]);
});

test("matching: a plain 'tax documents are ready' from a named sender ticks that sender's forms, never a May form", () => {
  assert.deepStrictEqual(matchEmail(mail({ from: "info@broker.example", subject: "Your tax documents are ready" }), FORMS, 2026).forms, ["b1"]);
  assert.deepStrictEqual(matchEmail(mail({ from: "x@hsa.example", subject: "Your tax forms are available online" }), FORMS, 2026).forms, ["c1"], "5498-SA comes in May: only its own code ticks it");
  const r = matchEmail(mail({ from: "x@stranger.example", subject: "Your tax documents are ready" }), FORMS, 2026);
  assert.deepStrictEqual([r.forms, r.taxDoc], [[], true], "a tax email from a sender nobody names goes to 'Other tax emails'");
});

test("matching: forms that name no sender take the first match by code (W-2, giving, property tax)", () => {
  assert.deepStrictEqual(matchEmail(mail({ from: "payroll@employer.example", subject: "Your W-2 is now available" }), FORMS, 2026).forms, ["d1"]);
  assert.deepStrictEqual(matchEmail(mail({ from: "office@church.example", date: "2027-01-10", subject: "2026 Contribution Statement" }), FORMS, 2026).forms, ["e1"]);
  assert.deepStrictEqual(matchEmail(mail({ from: "tax@county.example", date: "2026-10-15", subject: "Your 2026 property tax statement is ready" }), FORMS, 2026).forms, ["f1"], "property tax statements may come in October");
});

test("matching: marketing, other years, early forms and arrived forms are left alone", () => {
  for (const [why, m] of [
    ["marketing", mail({ subject: "Get ready for tax season", snippet: "Make sure you can access your upcoming tax documents" })],
    ["scam warning", mail({ subject: "Stay ahead of tax scammers", snippet: "your tax documents are available" })],
    ["contribute nudge", mail({ from: "x@hsa.example", subject: "Contribute more to your HSA before 12/31", snippet: "tax forms" })],
    ["a statement, not a tax form", mail({ subject: "Your banking statement is available" })],
    ["last year's form", mail({ subject: "Corrected 2025 Form 1099-INT is ready" })],
    ["a 1099 before January", mail({ date: "2026-12-20", subject: "Your 1099-INT is ready" })],
    ["giving before October", mail({ from: "a@church.example", date: "2026-09-01", subject: "Giving statement" })],
  ]) assert.deepStrictEqual(matchEmail(m, FORMS, 2026).forms, [], why);
  assert.deepStrictEqual(matchEmail(mail({ subject: "Your 1099-INT is ready" }), [form("a1", "1099-INT", ["bank.example"], "arrived")], 2026).forms, []);
});

test("an email is cleaned: amounts masked, odd ids and dates refused, only Gmail links", () => {
  const e = cleanEmail({ thread_id: "abc123def", from: "a@b.example", subject: "<b>1099</b>", date: "2027-01-05T10:00:00Z", view_url: "javascript:alert(1)", snippet: "Interest paid $1,234.56 in 2026" });
  assert.strictEqual(e.snippet, "Interest paid $… in 2026");
  assert.strictEqual(e.view_url, null);
  assert.strictEqual(e.date, "2027-01-05");
  assert.strictEqual(cleanEmail({ thread_id: "../x", date: "2027-01-05" }), null);
  assert.strictEqual(cleanEmail({ thread_id: "abc123def", date: "2027-02-30" }), null);
});

test("the checklist: seeded, a new year copies last year's list as waiting, add / tick / untick / remove", () => {
  const t = mk({ year: 2026 });
  const l = t.list();
  assert.strictEqual(l.year, 2026);
  assert.strictEqual(l.total, DEFAULT_FORMS.length);
  assert.ok(l.forms.every((f) => f.state === "waiting" && /^[0-9a-f]{12}$/.test(f.id)));
  const added = t.addForm({ label: "1099-INT: Credit union", code: "1099-INT", senders: ["CU.example", "not a domain", "@cu2.example"] }, "Mom");
  assert.deepStrictEqual(added.form.senders, ["cu.example", "cu2.example"]);
  assert.strictEqual(t.addForm({ label: "  " }).status, 400);
  assert.strictEqual(t.addForm({ label: "x", code: "nonsense" }).form.code, "other");
  const id = added.form.id;
  assert.strictEqual(t.setForm(id, { state: "arrived" }, "Alex").form.how, "hand");
  assert.strictEqual(t.setForm(id, { state: "arrived" }).form.arrived_on, "2027-01-20");
  assert.strictEqual(t.setForm(id, { state: "waiting" }).form.arrived_on, null);
  assert.strictEqual(t.setForm("000000000000", { state: "arrived" }).status, 404);
  assert.strictEqual(t.removeForm(id).ok, true);
  assert.strictEqual(t.removeForm(id).status, 404);
  // a new tax year (July on): last year's list, all waiting again
  const dir = fs.mkdtempSync(path.join(tmp, "yr-"));
  const y26 = createTaxes({ dir, now: () => Date.parse("2027-03-01T12:00:00Z") });
  const one = y26.list().forms[0].id;
  y26.setForm(one, { state: "arrived" });
  y26.addForm({ label: "Kept for next year", code: "W-2" });
  const y27 = createTaxes({ dir, now: () => Date.parse("2027-08-01T12:00:00Z") }).list();
  assert.deepStrictEqual([y27.year, y27.started_from, y27.total, y27.left], [2027, 2026, DEFAULT_FORMS.length + 1, DEFAULT_FORMS.length + 1]);
  assert.strictEqual(taxYearFor("2027-04-14"), 2026);
  assert.strictEqual(taxYearFor("2026-12-11"), 2026);
});

test("the schedule: weekly Mondays from Jan 1 to Apr 15, Scan now any time, a stale claim is retaken, results only for the scan in progress", () => {
  clock = Date.parse("2026-12-11T12:00:00Z");
  const t = mk({ year: 2026 });
  assert.strictEqual(t.claim().scan, null, "December: no weekly scan yet");
  t.scanNow();
  const s = t.claim().scan;
  assert.deepStrictEqual([s.year, s.since, s.today], [2026, "2026-10-01", "2026-12-11"]);
  assert.ok(s.senders.includes("chase.com"));
  assert.strictEqual(t.claim().scan, null, "one at a time");
  assert.strictEqual(t.results({ scan_id: "nope", emails: [] }).status, 409);
  assert.deepStrictEqual(t.results({ scan_id: s.id, emails: [] }), { ok: true, read: 0, arrived: 0, unsorted: 0 });
  assert.strictEqual(t.claim().scan, null);
  clock = Date.parse("2027-01-04T15:00:00Z");                        // a Monday in the season
  const s2 = t.claim().scan;
  assert.ok(s2, "first Monday of the season");
  clock += 31 * 60e3;
  const s3 = t.claim().scan;
  assert.ok(s3 && s3.id !== s2.id, "a claim older than 30 minutes is taken again");
  t.results({ scan_id: s3.id, error: "Not run: Alex's Ask questions for today are used up." });
  assert.match(t.list().scan.last_error, /used up/);
  clock += 7 * 3600e3;
  const s4 = t.claim().scan;
  assert.ok(s4, "retried after 6 hours");
  t.results({ scan_id: s4.id, emails: [] });
  assert.strictEqual(t.list().scan.next_after, "2027-01-11T14:00:00.000Z", "then next Monday");
  clock = Date.parse("2027-04-19T15:00:00Z");
  assert.strictEqual(t.claim().scan, null, "after April 15 only by hand");
  assert.strictEqual(nextMonday(Date.parse("2027-01-04T10:00:00Z")), "2027-01-04T14:00:00.000Z");
  assert.strictEqual(nextMonday(Date.parse("2027-01-03T20:00:00Z")), "2027-01-04T14:00:00.000Z");
});

test("a scan ticks forms, keeps unmatched tax emails aside, uses a thread once, and pushes 'all arrived' once only", () => {
  clock = Date.parse("2027-02-01T15:00:00Z");
  const pushes = [];
  const t = mk({ year: 2026, onAllArrived: (y, n) => pushes.push([y, n]) });
  const st = t._read();
  st.forms = [form("aaaaaaaaaaa1", "1099-INT", ["bank.example"]), form("aaaaaaaaaaa2", "W-2", [])];
  t._write(st);
  const run = (emails) => { t.scanNow(); const s = t.claim().scan; return t.results({ scan_id: s.id, emails }); };
  const r = run([
    { thread_id: "thread0001", from: "x@bank.example", subject: "Your Form 1099-INT is ready", date: "2027-01-28", view_url: "https://mail.google.com/mail/u/0/#all/thread0001", snippet: "Interest $12.00" },
    { thread_id: "thread0002", from: "x@stranger.example", subject: "Your 2026 tax forms are available", date: "2027-01-29" },
    { thread_id: "thread0003", from: "x@shop.example", subject: "Your order has shipped", date: "2027-01-29" },
  ]);
  assert.deepStrictEqual(r, { ok: true, read: 3, arrived: 1, unsorted: 1 });
  const l = t.list();
  const f = l.forms.find((x) => x.id === "aaaaaaaaaaa1");
  assert.deepStrictEqual([f.state, f.arrived_on, f.how, f.email.view_url], ["arrived", "2027-01-28", "scan", "https://mail.google.com/mail/u/0/#all/thread0001"]);
  assert.ok(!JSON.stringify(t._read()).includes("12.00") && !JSON.stringify(t._read()).includes("Interest"), "no snippet or amount is stored");
  assert.strictEqual(l.unsorted.length, 1);
  assert.deepStrictEqual(run([{ thread_id: "thread0002", from: "x@stranger.example", subject: "Your 2026 tax forms are available", date: "2027-01-29" }]).unsorted, 0, "a thread is used once");
  assert.strictEqual(pushes.length, 0);
  t.setForm("aaaaaaaaaaa2", { state: "arrived" });
  assert.deepStrictEqual(pushes, [[2026, 2]], "the last form in = one push");
  t.setForm("aaaaaaaaaaa2", { state: "waiting" });
  t.setForm("aaaaaaaaaaa2", { state: "arrived" });
  const u = t.list().unsorted[0];
  assert.strictEqual(t.unsortedAdd(u.id, {}).form.state, "arrived");
  run([{ thread_id: "thread0009", from: "x@bank.example", subject: "Your Form 1099-INT is ready", date: "2027-02-01" }]);
  assert.strictEqual(pushes.length, 1, "never twice in a year, even after an untick and a new form");
  assert.ok(t.list().all_arrived_push_at);
  assert.strictEqual(t.unsortedDismiss("000000000000").status, 404);
});

// ---- through the hub: who may see it
let hub, base;
test.before(async () => {
  const apps = require("../src/apps");
  apps.length = 0;
  require("../src/inbox").inbox.runnerToken();
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => hub.close());
const as = (email, url, o = {}) => fetch(base + url, { ...o, headers: { ...(email ? { "Cf-Access-Authenticated-User-Email": email } : {}), ...(o.body ? { "Content-Type": "application/json" } : {}), ...(o.headers || {}) } });

test("access: Alex and Sam see the list and the page; kids, the extended family and strangers get 403", async () => {
  for (const who of ["alex@x.example", "mom@x.example"]) {
    assert.strictEqual((await as(who, "/_hub/taxes")).status, 200, who);
    const page = await as(who, "/taxes/");
    assert.strictEqual(page.status, 200, who);
    assert.match(await page.text(), /Tax forms/);
  }
  for (const who of ["kid@x.example", "bro@y.example", "nobody@z.example", null]) {
    assert.strictEqual((await as(who, "/_hub/taxes")).status, 403, `${who} list`);
    assert.strictEqual((await as(who, "/taxes/")).status, 403, `${who} page`);
    assert.strictEqual((await as(who, "/_hub/taxes/scan-now", { method: "POST", body: "{}" })).status, 403, `${who} scan`);
    assert.strictEqual((await as(who, "/_hub/taxes/forms", { method: "POST", body: JSON.stringify({ label: "x" }) })).status, 403, `${who} add`);
  }
  assert.strictEqual((await as("mom@x.example", "/_hub/taxes/forms", { method: "POST", body: JSON.stringify({ label: "x" }), headers: { Origin: "https://evil.example" } })).status, 403, "cross-site writes refused");
  const add = await (await as("mom@x.example", "/_hub/taxes/forms", { method: "POST", body: JSON.stringify({ label: "1099-INT: Credit union", code: "1099-INT" }) })).json();
  assert.strictEqual(add.form.added_by, "Mom");
  assert.strictEqual((await as("alex@x.example", `/_hub/taxes/forms/${add.form.id}`, { method: "POST", body: JSON.stringify({ state: "arrived" }) })).status, 200);
  assert.strictEqual((await as("alex@x.example", `/_hub/taxes/forms/${add.form.id}`, { method: "DELETE" })).status, 200);
  assert.strictEqual((await as("alex@x.example", "/_hub/taxes/forms/..%2Fx", { method: "DELETE" })).status, 400);
  // the runner's doors need the runner token, whoever asks
  assert.strictEqual((await as("alex@x.example", "/_hub/taxes/runner/claim", { method: "POST", body: "{}" })).status, 401);
  const token = fs.readFileSync(path.join(process.env.INBOX_DIR, "inbox-runner-token.txt"), "utf8").trim();
  assert.strictEqual((await as(null, "/_hub/taxes/runner/claim", { method: "POST", body: "{}", headers: { "X-Runner-Token": token } })).status, 200);
  // the tile: adults only (October to April)
  const m = new Date().getUTCMonth() + 1;
  const keys = async (who) => (await (await as(who, "/_hub/apps")).json()).map((a) => a.key);
  if (m >= 10 || m <= 4) { assert.ok((await keys("mom@x.example")).includes("taxes")); assert.ok((await keys("alex@x.example")).includes("taxes")); }
  assert.ok(!(await keys("kid@x.example")).includes("taxes"));
  assert.ok(!(await keys("bro@y.example")).includes("taxes"));
});
