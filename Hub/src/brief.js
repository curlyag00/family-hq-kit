/*
 * brief.js - the Morning brief at the top of Alex's Today page (2026-10-24).
 *
 * Rules only, no model and no push: it reads the lists the Today route already built (calendar events, app items, inbox suggestions, the
 * Tech page's problems) and says in a few lines what the day looks like. Alex only (it mixes in the Tech page and his inbox).
 * Pure function: the route passes in the grouped lists, the date and the clock time in Chicago.
 */
const MAX_LINES = 6;

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const greeting = (hour) => (hour < 5 ? "Up late" : hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening");
const hm12 = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
const names = (list, n = 3) => list.slice(0, n).map((i) => i.title).join(", ") + (list.length > n ? ` and ${list.length - n} more` : "");

// groups: { overdue, today, week } as groupToday() returns them. nowHHMM: "07:05". -> { greeting, lines: [{ text, tone, link? }] }
function build(groups, { nowHHMM = "07:00", date } = {}) {
  const hour = Number(nowHHMM.slice(0, 2));
  const overdue = groups.overdue || [], today = (groups.today || []).filter((i) => !i.done), week = groups.week || [];
  const lines = [];

  // 1. The calendar: what is next, or what is left.
  const cal = today.filter((i) => i.app === "calendar");
  const timed = cal.filter((i) => i.at).sort((a, b) => a.at.localeCompare(b.at));
  const upcoming = timed.filter((i) => i.at >= nowHHMM);
  const allDay = cal.filter((i) => !i.at);
  if (upcoming.length) {
    const n = upcoming[0];
    lines.push({ text: `Next: ${hm12(n.at)} ${n.title}${upcoming.length > 1 ? ` (then ${plural(upcoming.length - 1, "more event", "more events")} today)` : ""}`, tone: "" });
  } else if (timed.length) lines.push({ text: `Nothing else on the calendar today (${plural(timed.length, "event", "events")} already done).`, tone: "" });
  else if (!allDay.length) lines.push({ text: "Nothing on the calendar today.", tone: "" });
  if (allDay.length) lines.push({ text: `All day: ${names(allDay)}`, tone: "" });

  // 2. Late things, then today's things (calendar and inbox suggestions are counted on their own lines).
  const lateTasks = overdue.filter((i) => i.app !== "calendar");
  if (lateTasks.length) lines.push({ text: `${plural(lateTasks.length, "thing is", "things are")} overdue: ${names(lateTasks)}`, tone: lateTasks.some((i) => i.tone === "bad") ? "bad" : "warn" });
  const due = today.filter((i) => i.app !== "calendar" && i.app !== "inbox" && i.app !== "tech" && i.app !== "media");
  if (due.length) lines.push({ text: `Due today: ${names(due)}`, tone: due.some((i) => i.tone === "bad") ? "warn" : "" });
  else if (!lateTasks.length) lines.push({ text: "Nothing due today and nothing overdue.", tone: "good" });

  // 3. Alex's own queue: inbox suggestions and HQ PC problems.
  const sug = today.filter((i) => i.app === "inbox");
  if (sug.length) lines.push({ text: `${plural(sug.length, "suggestion", "suggestions")} from your inbox waiting for a yes or no.`, tone: "" });
  const tech = [...overdue, ...today].filter((i) => i.app === "tech" && i.tone === "bad");
  const media = today.filter((i) => i.app === "media");
  if (tech.length) lines.push({ text: `HQ PC: ${names(tech, 2)}`, tone: "bad", link: "/tech/" });
  else if (media.length) lines.push({ text: media[0].title, tone: "warn", link: "/media/" });

  // 4. Tomorrow, when it is not empty (a heads-up for the evening).
  if (date && hour >= 15) {
    const tomorrow = new Date(Date.parse(date + "T00:00:00Z") + 864e5).toISOString().slice(0, 10);
    const t = week.filter((i) => i.due === tomorrow);
    if (t.length) lines.push({ text: `Tomorrow: ${names(t)}`, tone: "" });
  }

  return { greeting: greeting(hour), lines: lines.slice(0, MAX_LINES) };
}

module.exports = { build, greeting, hm12 };
