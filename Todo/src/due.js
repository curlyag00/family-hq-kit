/*
 * due.js - which pushes are due right now? Pure; the timer in server.js calls it once a minute.
 *
 * For each open task with a date:
 *   "remind": at remind_at on the due day, to the assignee only (A4), if the due moment is still ahead.
 *   "due":    at due_time (18:00 if only a date, A2), to the assignee AND the person who gave it (A3).
 * A push is only ever due ONCE per (task, kind, person) - the `sent` set holds what the pushes table already has, so a restart never
 * double-sends - and one older than STALE_MIN is skipped (the machine was off all day: do not nag about this morning at midnight).
 */
const T = require("./time");

const STALE_MIN = 12 * 60;

// tasks: open tasks { id, title, assignee, created_by, due_date, due_time, remind_at };  sent: Set of "id|kind|email"
// dueTimeFor(email) -> "HH:MM" (TD2-5: each person's usual time for a task with no time); default 18:00
function duePushes(tasks, sent, nowDate, nowTime, dueTimeFor = () => T.DEFAULT_DUE_TIME) {
  const now = T.wallMinutes(nowDate, nowTime);
  const out = [];
  for (const t of tasks) {
    if (!t.due_date) continue;
    const dueAt = T.wallMinutes(t.due_date, t.due_time || dueTimeFor(t.assignee) || T.DEFAULT_DUE_TIME);
    if (now >= dueAt) {
      if (now - dueAt > STALE_MIN) continue;
      const to = [...new Set([t.assignee, t.created_by].filter(Boolean))];
      for (const email of to) if (!sent.has(`${t.id}|due|${email}`)) out.push({ task: t, kind: "due", to: email });
    } else if (t.remind_at) {
      const at = T.wallMinutes(t.due_date, t.remind_at);
      if (now >= at && now - at <= STALE_MIN && !sent.has(`${t.id}|remind|${t.assignee}`)) out.push({ task: t, kind: "remind", to: t.assignee });
    }
  }
  return out;
}

// The morning digest (ENHANCEMENTS TD-3): once a day per person, from DIGEST_TIME until DIGEST_END, ONE push listing the tasks still open from
// BEFORE today. A task's own due push only ever fires once, so without this a forgotten task goes quiet for good. Assignee only.
// sent holds "0|digest-<date>|<email>" (the pushes table, task_id 0), so a restart never repeats it.
const DIGEST_TIME = "08:00", DIGEST_END = "12:00";
function digestPushes(tasks, sent, nowDate, nowTime) {
  const now = T.wallMinutes(nowDate, nowTime);
  if (now < T.wallMinutes(nowDate, DIGEST_TIME) || now > T.wallMinutes(nowDate, DIGEST_END)) return [];
  const by = new Map();
  for (const t of tasks) {
    if (!t.due_date || t.due_date >= nowDate || !t.assignee) continue;
    if (!by.has(t.assignee)) by.set(t.assignee, []);
    by.get(t.assignee).push(t);
  }
  const out = [];
  for (const [to, list] of by) {
    if (sent.has(`0|digest-${nowDate}|${to}`)) continue;
    list.sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : a.id - b.id));
    out.push({ kind: `digest-${nowDate}`, to, tasks: list });
  }
  return out;
}

// TD2-5: the quiet "here's your list today" push. For each person who turned it on (settings: { email, list_push, list_time }): once a day, from
// list_time for 4 hours, ONE low-urgency push naming today's open tasks; nothing when there are none. sent holds "0|list-<date>|<email>".
function listPushes(tasks, settings, sent, nowDate, nowTime) {
  const now = T.wallMinutes(nowDate, nowTime);
  const out = [];
  for (const s of settings) {
    if (!s.list_push) continue;
    const at = T.wallMinutes(nowDate, s.list_time || "07:00");
    if (now < at || now - at > 240 || sent.has(`0|list-${nowDate}|${s.email}`)) continue;
    const mine = tasks.filter((t) => t.assignee === s.email && t.due_date === nowDate).sort((a, b) => String(a.due_time || "99").localeCompare(String(b.due_time || "99")) || a.id - b.id);
    if (mine.length) out.push({ kind: `list-${nowDate}`, to: s.email, tasks: mine });
  }
  return out;
}

module.exports = { duePushes, digestPushes, listPushes, STALE_MIN };
