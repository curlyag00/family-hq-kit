/*
 * notify.js - phone pushes for Chores (CH-1, 2026-11-04), through the hub's notification service (access\hubpush.js): quiet hours,
 * mute and urgency are the hub's job, so nothing here buzzes at night. Best effort and never throws: a failed push must never undo a
 * chore action. Tests replace the sender with setSender(); HUB_PUSH=off silences it entirely.
 *
 *   a chore goes up (or repeats)  -> every kid          "New chore: <chore> (<$>)"
 *   a parent approves             -> that kid           "Approved: <chore> (<$>)"
 *   a parent sends one back       -> that kid           "Sent back: <chore>" + the note
 *   a payout is recorded          -> that kid           "Paid: <$>"
 *   a kid marks one done          -> the adults        "<kid> finished: <chore>"   (CH2-2)
 *   a kid gives one back          -> the adults        "<kid> gave back <chore>"   (CH2-2)
 *   claimed 3+ days, not done     -> that kid, once     "Still on your list: <chore>"
 */
const path = require("path");

let sender = null;
const hubpush = () => require(process.env.HUBPUSH_MODULE || path.join(__dirname, "..", "..", "access", "hubpush"));
const send = (m) => (sender ? sender(m) : hubpush().pushAlex(m));
function setSender(fn) { sender = fn; }

const emailOf = (PEOPLE, name) => { const p = PEOPLE.people().find((x) => x.name === name); return p ? p.email : null; };

async function go(PEOPLE, names, msg) {
  const out = [];
  for (const name of names) {
    const to = emailOf(PEOPLE, name);
    if (!to) continue;
    try { out.push(await send({ ...msg, to, app: "chores", urgency: "low", source: "chores", link: msg.link || "/chores/" })); }
    catch (e) { out.push({ ok: false, error: e.message }); }
  }
  return out;
}

// ev = { kind: "posted"|"approved"|"rejected"|"paid", chore, money, kid, note, kids }
const adults = (PEOPLE) => PEOPLE.people().filter((p) => p.adult || p.level === "private").map((p) => p.name);

function onEvent(PEOPLE, ev) {
  const money = ev.money ? ` (${ev.money})` : "";
  switch (ev.kind) {
    case "posted": return go(PEOPLE, ev.kids || [], { title: `New chore: ${ev.chore}${money}`, body: "Open Chores to take it or pass.", tag: `chore-open-${ev.job}` });
    case "approved": return go(PEOPLE, [ev.kid], { title: `Approved: ${ev.chore}${money}`, body: "It will be in your pay on Sunday.", tag: `chore-ok-${ev.job}` });
    case "rejected": return go(PEOPLE, [ev.kid], { title: `Sent back: ${ev.chore}`, body: ev.note || "Please look at it again.", tag: `chore-back-${ev.job}` });
    case "paid": return go(PEOPLE, [ev.kid], { title: `Paid: ${ev.money}`, body: ev.note || "Your chore money has been paid.", tag: `chore-paid-${ev.kid}` });
    case "done": return go(PEOPLE, adults(PEOPLE), { title: `${ev.kid} finished: ${ev.chore}`, body: "Open Chores to check it and approve.", tag: `chore-done-${ev.job}` });
    case "released": return go(PEOPLE, adults(PEOPLE), { title: `${ev.kid} gave back: ${ev.chore}`, body: "It is open again.", tag: `chore-gaveback-${ev.job}` });
    default: return Promise.resolve([]);
  }
}

// Once an hour: a job claimed 3+ days ago and not done gets ONE gentle reminder (jobs.nudged_at records it, so a restart never repeats it).
async function nudgeTick(db, PEOPLE, now = new Date()) {
  const cutoff = new Date(now.getTime() - 3 * 86400000).toISOString();
  const rows = db.prepare("SELECT j.id, j.claimed_by, c.name AS chore FROM jobs j JOIN chores c ON c.id=j.chore_id WHERE j.state='claimed' AND j.nudged_at IS NULL AND j.claimed_at <= ?").all(cutoff);
  for (const r of rows) {
    db.prepare("UPDATE jobs SET nudged_at=? WHERE id=? AND nudged_at IS NULL").run(now.toISOString(), r.id);
    await go(PEOPLE, [r.claimed_by], { title: `Still on your list: ${r.chore}`, body: "Mark it done when it is finished, or hand it back so someone else can.", tag: `chore-nudge-${r.id}` });
  }
  return rows.length;
}

// Kids loop (2026-12-02): the "well done" toast for the kid who just finished a chore (hub event marked cheer, shown once by the kid's page
// through familyUI.cheers). Never a phone push, never to a parent. Tests replace it with setCheer(); HUB_PUSH=off sends nothing.
let cheerFn = null;
function setCheer(fn) { cheerFn = fn; }
async function cheer(PEOPLE, kid, what, key) {
  const to = emailOf(PEOPLE, kid);
  if (!to) return { ok: false };
  const m = { to, app: "chores", what, key, link: "/chores/" };
  try { return await (cheerFn ? cheerFn(m) : hubpush().cheer(m)); } catch (e) { return { ok: false, error: e.message }; }
}

module.exports = { onEvent, nudgeTick, setSender, setCheer, cheer };
