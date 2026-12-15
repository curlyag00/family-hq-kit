#!/usr/bin/env node
// seed-sample.js - fill House, To-do and Chores with a little sample data, so a fresh install has something to look at.
//
//   node scripts\seed-sample.js                       through the hub at http://127.0.0.1:7800
//   node scripts\seed-sample.js --hub http://127.0.0.1:7800 --again
//
// Everything goes in through the hub, signed in as the people in access\people.json (the owner, the second adult and the
// kids), exactly as their phones would. It runs once: it leaves Hub\data\sample-seeded.json behind and stops if that is
// there (--again runs it anyway; Chores refuses a chore name twice, so a second run adds only To-do and House copies).
// Delete the sample rows in each app when you are done with them.

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const HUB = String(opt("--hub", "http://127.0.0.1:7800")).replace(/\/+$/, "");
const MARKER = opt("--marker", path.join(ROOT, "Hub", "data", "sample-seeded.json"));
const PEOPLE = opt("--people", process.env.PEOPLE_FILE || path.join(ROOT, "access", "people.json"));

function cast() {
  const people = JSON.parse(fs.readFileSync(PEOPLE, "utf8")).people || [];
  const owner = people.find((p) => p.level === "private");
  const adult = people.find((p) => p.level === "adult") || owner;
  const kids = people.filter((p) => p.level === "kid");
  if (!owner) throw new Error(`No 'private' person in ${PEOPLE}`);
  return { owner, adult, kids };
}

async function call(as, method, p, body) {
  const r = await fetch(HUB + p, {
    method,
    headers: { "Cf-Access-Authenticated-User-Email": as.email, "Content-Type": "application/json", Origin: HUB },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await r.json(); } catch { /* not json */ }
  return { status: r.status, json };
}

// The sample rows. Dates are relative to today, so the Today page has something due.
function plan({ owner, adult, kids }) {
  const day = (n) => { const d = new Date(Date.now() + n * 86400000); return d.toISOString().slice(0, 10); };
  const kid = (i) => kids[i % Math.max(1, kids.length)] || adult;
  return {
    house: [
      { title: "Change the furnace filter", every_n: 3, every_unit: "month" },
      { title: "Test the smoke alarms", every_n: 1, every_unit: "month" },
      { title: "Clean the gutters", every_n: 6, every_unit: "month", outdoor: 1 },
      { title: "Flush the water heater", every_n: 1, every_unit: "year" },
    ],
    todo: [
      { as: owner, body: { title: "Renew the car registration", due_date: day(5), important: true } },
      { as: owner, body: { title: "Call the plumber about the kitchen tap", due_date: day(1) } },
      { as: adult, body: { title: "Book the dentist for everyone", due_date: day(10) } },
      { as: adult, body: { title: "Water the plants", repeat: { type: "weekly", days: [] } } },
      ...kids.map((k, i) => ({ as: owner, body: { title: ["Practice piano", "Read for 20 minutes", "Pack the school bag"][i % 3], assignee: k.email, repeat: { type: "daily" } } })),
    ],
    chores: [
      { name: "Empty the dishwasher", pay_cents: 100, repeat_days: 1, post: day(0) },
      { name: "Take out the recycling", pay_cents: 150, repeat_days: 7, post: day(1) },
      { name: "Vacuum the living room", pay_cents: 300, repeat_days: 7, post: day(2) },
      { name: "Wash the car", pay_cents: 500, repeat_days: 14, post: null },
    ],
    kid: kid(0),
  };
}

async function main() {
  if (fs.existsSync(MARKER) && !args.includes("--again")) {
    console.log(`Already seeded (${MARKER}). Add --again to seed once more.`);
    return 0;
  }
  const c = cast();
  const p = plan(c);
  const done = { house: 0, todo: 0, chores: 0, jobs: 0 };
  const problems = [];
  const expect = (what, r, ok = [200, 201]) => { if (!ok.includes(r.status)) problems.push(`${what}: HTTP ${r.status} ${JSON.stringify(r.json || "").slice(0, 120)}`); return ok.includes(r.status); };

  const up = await fetch(HUB + "/healthz").then((r) => r.ok, () => false);
  if (!up) { console.error(`The hub does not answer at ${HUB}/healthz. Start it first (docs\\INSTALL.md).`); return 2; }

  for (const t of p.house) if (expect(`House: ${t.title}`, await call(c.owner, "POST", "/house/api/tasks", t))) done.house++;
  for (const t of p.todo) if (expect(`To-do: ${t.body.title}`, await call(t.as, "POST", "/todo/api/tasks", t.body))) done.todo++;
  for (const ch of p.chores) {
    const r = await call(c.owner, "POST", "/chores/api/chores", { name: ch.name, pay_cents: ch.pay_cents, repeat_days: ch.repeat_days });
    if (r.status === 409) continue;   // there already (a second run)
    if (!expect(`Chores: ${ch.name}`, r)) continue;
    done.chores++;
    if (ch.post && r.json && r.json.id) if (expect(`Chores: post ${ch.name}`, await call(c.owner, "POST", `/chores/api/chores/${r.json.id}/post`, { due: ch.post }))) done.jobs++;
  }

  console.log(`Seeded: ${done.house} House tasks, ${done.todo} To-do tasks, ${done.chores} chores (${done.jobs} posted for the kids).`);
  if (problems.length) { console.error("Problems:\n  " + problems.join("\n  ")); return 1; }
  fs.mkdirSync(path.dirname(MARKER), { recursive: true });
  fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), ...done }, null, 2));
  return 0;
}

if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(2); });
module.exports = { plan, cast };
