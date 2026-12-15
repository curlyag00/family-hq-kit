/*
 * perms.js - who may do what to a task (Alex's rules, 2026-10-31). Pure; the SERVER calls it on every request and the browser
 * only hides what the server would refuse.
 *
 *   viewer = { email, adult }           (adult = Alex or Sam, from access\people.json)
 *   task   = { assignee, created_by, done_at, done_by }
 *
 * A kid has full control only of a task they made for themselves ("own"). On a task a parent gave them they can tick checklist
 * items, add a note and complete it, and nothing else: no delete, no change to title, date, time, repeat, notes or assignee,
 * no skip. They can take back their own completion for UNDO_MS (the Undo button).
 */
const UNDO_MS = 2 * 60 * 1000; // assumption: how long after finishing a kid may reopen a parent's task

const isOwn = (v, t) => t.created_by === v.email && t.assignee === v.email;
const isAssignee = (v, t) => t.assignee === v.email;

function can(v, action, t, now = Date.now()) {
  if (!v || !v.email) return false;
  if (v.adult) return true;
  switch (action) {
    case "view": return isAssignee(v, t) || t.created_by === v.email;
    case "check": case "note": return isAssignee(v, t) || t.created_by === v.email;
    case "complete": return isAssignee(v, t);
    case "reopen":
      if (isOwn(v, t)) return true;
      return isAssignee(v, t) && t.done_by === v.email && !!t.done_at && now - Date.parse(t.done_at) <= UNDO_MS;
    case "edit": case "skip": case "delete": return isOwn(v, t);
    case "assign": return false; // only an adult picks someone else
    // TD-2: a kid asks for more time on a task a PARENT gave them (their own tasks they just edit). Deciding is for adults only (the top of can()).
    case "ask_time": return isAssignee(v, t) && !isOwn(v, t) && !t.done_at;
    default: return false;
  }
}

// May this viewer create a task for `assignee`?
const canCreateFor = (v, assignee) => !!v && !!v.email && (v.adult || assignee === v.email);

module.exports = { can, canCreateFor, isOwn, UNDO_MS };
