/*
 * parse.js - fast add: "Feed the fish every day 7am @Max !" -> a task. Rules only, no model. Pure.
 *
 * ONE file used by both sides: the browser (live chips while typing) and the server (tests, and the assistant later).
 *   parse(text, { today:"YYYY-MM-DD", nowTime:"HH:MM", people:[{name,email}], viewer:{email, adult} })
 *   -> { title, due_date, due_time, repeat, assignee (email|null), important, chips:[{kind,label,bad?}] }
 *
 * Understands: today, tomorrow, weekday names (mon..sunday; "next fri" is the same, the first one after today), nov 12, 12 nov,
 * 11/12 (month/day), 2026-11-12, in 3 days/weeks/months, 7pm, 7:30am, 19:30, noon, midnight, every day|weekday|week|month|year,
 * every mon,wed | every friday | every 2 weeks | every 1st | every last fri, after 3 days, @Name (first name), @me, ! (important).
 * Anything it does not understand stays in the title. A kid who types @SomeoneElse gets an error chip and the task stays theirs.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.todoParse = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const DAY_RE = "sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?";
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const MONTH_RE = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

  const dayIndex = (s) => DAYS.findIndex((d) => d.startsWith(s.toLowerCase().slice(0, 3)));
  const monthIndex = (s) => MONTHS.findIndex((m) => m.startsWith(s.toLowerCase().slice(0, 3))) + 1;
  const utc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const addDays = (iso, n) => new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10);
  const weekday = (iso) => new Date(utc(iso)).getUTCDay();
  const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, "0");
  const ordinal = (n) => `${n}${["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
  const DAY3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function nextWeekday(today, wd) { // the first such day strictly after today
    for (let i = 1; i <= 7; i++) if (weekday(addDays(today, i)) === wd) return addDays(today, i);
    return today;
  }
  function fmtTime(t) { const h = +t.slice(0, 2), m = t.slice(3); return `${h % 12 || 12}${m === "00" ? "" : ":" + m}${h < 12 ? "am" : "pm"}`; }
  function fmtDate(iso, today) {
    if (iso === today) return "Today";
    if (iso === addDays(today, 1)) return "Tomorrow";
    const d = new Date(utc(iso));
    const nice = `${DAY3[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()].slice(0, 3).replace(/^./, (c) => c.toUpperCase())} ${d.getUTCDate()}`;
    return nice;
  }

  // Cut the first match of `re` out of s. Returns { s, m } (m null if none). Matches only at word edges.
  function take(s, re) {
    const m = re.exec(s);
    if (!m) return { s, m: null };
    return { s: (s.slice(0, m.index) + " " + s.slice(m.index + m[0].length)), m };
  }

  function parse(text, ctx) {
    const today = ctx.today;
    const nowTime = ctx.nowTime || "00:00";
    const people = ctx.people || [];
    const viewer = ctx.viewer || {};
    let s = " " + String(text || "") + " ";
    const out = { title: "", due_date: null, due_time: null, repeat: null, assignee: null, important: false, chips: [] };
    let r;

    // ! = important (a standalone "!" or one stuck to the end of the text)
    r = take(s, /(^|\s)!+(?=\s|$)/);
    if (r.m) { s = r.s; out.important = true; out.chips.push({ kind: "important", label: "Important" }); }

    // @Name
    r = take(s, /(^|\s)@([A-Za-z][A-Za-z'-]*)(?=\s|$|[.,!?])/);
    if (r.m) {
      const nm = r.m[2].toLowerCase();
      const me = people.find((p) => p.email === viewer.email);
      const person = nm === "me" ? me : people.find((p) => p.name.toLowerCase() === nm);
      if (!person) { /* unknown name: leave the text where it was */ }
      else {
        s = r.s;
        if (!viewer.adult && person.email !== viewer.email) out.chips.push({ kind: "error", label: "You can only make tasks for yourself", bad: true });
        else { out.assignee = person.email; out.chips.push({ kind: "assignee", label: person.name }); }
      }
    }

    // ---- repeat
    let repeat = null, repeatLabel = "";
    const dayList = `(?:${DAY_RE})(?:\\s*(?:,|and|&)\\s*(?:${DAY_RE}))*`;
    const tryRepeat = () => {
      let m;
      // after N days
      r = take(s, /\bafter\s+(\d+)\s+days?\b/i);
      if (r.m) { s = r.s; return { type: "after", n: +r.m[1] }; }
      // every last fri
      r = take(s, new RegExp(`\\bevery\\s+last\\s+(${DAY_RE})\\b`, "i"));
      if (r.m) { s = r.s; return { type: "monthly_last", n: 1, weekday: dayIndex(r.m[1]) }; }
      // every 1st / every 15th
      r = take(s, /\bevery\s+(\d{1,2})(?:st|nd|rd|th)\b/i);
      if (r.m && +r.m[1] >= 1 && +r.m[1] <= 31) { s = r.s; return { type: "monthly", n: 1, day: +r.m[1] }; }
      // every 2 weeks / every 3 days / every 2 months
      r = take(s, /\bevery\s+(\d+)\s+(day|week|month)s?\b/i);
      if (r.m && +r.m[1] >= 1) {
        s = r.s; const n = +r.m[1], u = r.m[2].toLowerCase();
        return u === "day" ? { type: "daily", n } : u === "week" ? { type: "weekly", n, days: [] } : { type: "monthly", n, day: 0 };
      }
      r = take(s, /\bevery\s+(other)\s+(day|week|month)\b/i);
      if (r.m) {
        s = r.s; const u = r.m[2].toLowerCase();
        return u === "day" ? { type: "daily", n: 2 } : u === "week" ? { type: "weekly", n: 2, days: [] } : { type: "monthly", n: 2, day: 0 };
      }
      // every mon,wed / every friday
      r = take(s, new RegExp(`\\bevery\\s+(${dayList})\\b`, "i"));
      if (r.m) {
        s = r.s;
        const days = [...new Set(r.m[1].split(/\s*(?:,|and|&)\s*/i).map((d) => dayIndex(d)))].sort();
        return { type: "weekly", n: 1, days };
      }
      r = take(s, /\bevery\s+weekdays?\b/i);
      if (r.m) { s = r.s; return { type: "weekdays" }; }
      r = take(s, /\b(?:every\s*day|daily)\b/i);
      if (r.m) { s = r.s; return { type: "daily", n: 1 }; }
      r = take(s, /\b(?:every\s+week|weekly)\b/i);
      if (r.m) { s = r.s; return { type: "weekly", n: 1, days: [] }; }
      r = take(s, /\b(?:every\s+month|monthly)\b/i);
      if (r.m) { s = r.s; return { type: "monthly", n: 1, day: 0 }; }
      r = take(s, /\b(?:every\s+year|yearly|annually)\b/i);
      if (r.m) { s = r.s; return { type: "yearly", month: 0, day: 0 }; }
      return null;
    };
    repeat = tryRepeat();

    // ---- time (before date so "7pm" never reads as part of a date)
    let time = null;
    r = take(s, /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)(?=\s|$|[.,!?])/i);
    if (r.m) {
      let h = +r.m[1]; const mi = r.m[2] ? +r.m[2] : 0; const pm = /^p/i.test(r.m[3]);
      if (h >= 1 && h <= 12 && mi < 60) { s = r.s; h = (h % 12) + (pm ? 12 : 0); time = `${pad(h)}:${pad(mi)}`; }
    }
    if (!time) {
      r = take(s, /\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s|$|[.,!?])/);
      if (r.m) { s = r.s; time = `${pad(+r.m[1])}:${r.m[2]}`; }
    }
    if (!time) {
      r = take(s, /\b(?:at\s+)?(noon|midnight)\b/i);
      if (r.m) { s = r.s; time = /noon/i.test(r.m[1]) ? "12:00" : "00:00"; }
    }

    // ---- date
    let date = null;
    const y0 = +today.slice(0, 4);
    const monthDay = (mo, d) => { // this year, or next if it has passed
      if (mo < 1 || mo > 12 || d < 1 || d > dim(y0, mo) + (mo === 2 ? 1 : 0)) return null;
      let y = y0, iso = `${y}-${pad(mo)}-${pad(Math.min(d, dim(y, mo)))}`;
      if (iso < today) { y = y0 + 1; iso = `${y}-${pad(mo)}-${pad(Math.min(d, dim(y, mo)))}`; }
      return iso;
    };
    const dateRes = [
      [/\b(\d{4})-(\d{2})-(\d{2})\b/, (m) => (+m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= dim(+m[1], +m[2]) ? m[0] : null)],
      [/\btoday\b/i, () => today],
      [/\btonight\b/i, () => { if (!time) time = "19:00"; return today; }],
      [/\b(?:tomorrow|tmrw|tmr)\b/i, () => addDays(today, 1)],
      [/\bin\s+(\d+)\s+(day|week|month)s?\b/i, (m) => {
        const n = +m[1];
        if (/day/i.test(m[2])) return addDays(today, n);
        if (/week/i.test(m[2])) return addDays(today, n * 7);
        const mo0 = +today.slice(5, 7) - 1 + n, y = y0 + Math.floor(mo0 / 12), mo = (mo0 % 12) + 1;
        return `${y}-${pad(mo)}-${pad(Math.min(+today.slice(8, 10), dim(y, mo)))}`;
      }],
      [new RegExp(`\\b(?:next\\s+|on\\s+)?(${DAY_RE})\\b`, "i"), (m) => nextWeekday(today, dayIndex(m[1]))],
      [new RegExp(`\\b(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, "i"), (m) => monthDay(monthIndex(m[1]), +m[2])],
      [new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_RE})\\b`, "i"), (m) => monthDay(monthIndex(m[2]), +m[1])],
      [/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/, (m) => {
        if (m[3]) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= dim(y, +m[1]) ? `${y}-${pad(+m[1])}-${pad(+m[2])}` : null; }
        return monthDay(+m[1], +m[2]);
      }],
    ];
    for (const [re, fn] of dateRes) {
      const rr = take(s, re);
      if (!rr.m) continue;
      const v = fn(rr.m);
      if (v) { s = rr.s; date = v; break; }
    }

    // ---- fill in what a repeat leaves open
    if (repeat) {
      if (repeat.type === "monthly" && !repeat.day) repeat.day = date ? +date.slice(8, 10) : +today.slice(8, 10);
      if (repeat.type === "yearly") { const a = date || today; repeat.month = +a.slice(5, 7); repeat.day = +a.slice(8, 10); }
      if (repeat.type === "weekly" && !repeat.days.length && repeat.n > 1) repeat.days = [weekday(date || today)];
      if (repeat.type === "weekly" && !repeat.days.length) repeat.days = [weekday(date || today)];
      if (!date) {
        date = today;
        // landing on the rule: a weekly or monthly rule starts on its first matching day
        if (repeat.type === "weekly") { for (let i = 0; i < 7; i++) { const d = addDays(today, i); if (repeat.days.includes(weekday(d))) { date = d; break; } } }
        else if (repeat.type === "weekdays") { for (let i = 0; i < 7; i++) { const d = addDays(today, i); const w = weekday(d); if (w >= 1 && w <= 5) { date = d; break; } } }
        else if (repeat.type === "monthly" && !(+today.slice(8, 10) <= repeat.day)) { const mo0 = +today.slice(5, 7), y = mo0 === 12 ? y0 + 1 : y0, mo = mo0 === 12 ? 1 : mo0 + 1; date = `${y}-${pad(mo)}-${pad(Math.min(repeat.day, dim(y, mo)))}`; }
        else if (repeat.type === "monthly") { date = `${today.slice(0, 7)}-${pad(Math.min(repeat.day, dim(y0, +today.slice(5, 7))))}`; }
        else if (repeat.type === "monthly_last") {
          for (let i = 0; i < 70; i++) { const d = addDays(today, i); if (weekday(d) === repeat.weekday && dim(+d.slice(0, 4), +d.slice(5, 7)) - +d.slice(8, 10) < 7) { date = d; break; } }
        }
        // a time that has already passed today starts tomorrow (for rules that run every day)
        if (time && date === today && time < nowTime && (repeat.type === "daily" || repeat.type === "weekdays")) {
          date = addDays(today, 1);
          if (repeat.type === "weekdays") while (weekday(date) === 0 || weekday(date) === 6) date = addDays(date, 1);
        }
      }
      out.repeat = repeat;
      out.chips.push({ kind: "repeat", label: describeRepeat(repeat) });
    }
    // a time with no date means today (or tomorrow if it has passed)
    if (time && !date) date = time < nowTime ? addDays(today, 1) : today;

    if (date) { out.due_date = date; out.chips.push({ kind: "date", label: fmtDate(date, today) }); }
    if (time) { out.due_time = time; out.chips.push({ kind: "time", label: fmtTime(time) }); }

    out.title = s.replace(/\s+/g, " ").replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "").trim();
    // the order chips read best: who, when, repeat, flag
    const order = { error: 0, assignee: 1, date: 2, time: 3, repeat: 4, important: 5 };
    out.chips.sort((a, b) => order[a.kind] - order[b.kind]);
    return out;
  }

  function describeRepeat(rule) {
    if (!rule) return "";
    const n = rule.n || 1;
    const every = (u) => (n === 1 ? `Every ${u}` : `Every ${n} ${u}s`);
    switch (rule.type) {
      case "daily": return every("day");
      case "weekdays": return "Every weekday";
      case "weekly": { const d = (rule.days || []).map((x) => DAY3[x]); return n === 1 ? (d.length ? `Every ${d.join(", ")}` : "Every week") : `Every ${n} weeks${d.length ? " on " + d.join(", ") : ""}`; }
      case "monthly": return `${every("month")} on the ${ordinal(rule.day)}`;
      case "monthly_last": return `${every("month")} on the last ${DAY3[rule.weekday]}`;
      case "yearly": return "Every year";
      case "after": return `${n} day${n === 1 ? "" : "s"} after I finish it`;
      default: return "";
    }
  }

  // TD2-4: a picture for a task, guessed from its title (the youngest reads little). First match wins; none = no picture.
  const ICONS = [
    [/teeth|tooth|brush your/i, "🪥"], [/\bbed\b|make (the |your )?bed/i, "🛏️"], [/shower|bath/i, "🛁"], [/homework|\bstudy|\bread(ing)?\b|\bbooks?\b/i, "📚"],
    [/\bdog\b|walk the dog|puppy/i, "🐕"], [/\bcat\b|litter/i, "🐈"], [/fish|aquarium/i, "🐠"], [/trash|garbage|recycl/i, "🗑️"],
    [/dish|dishwasher|plates/i, "🍽️"], [/laundry|clothes|socks|fold/i, "🧺"], [/\broom\b|tidy|clean up|\btoys?\b/i, "🧸"], [/piano|guitar|violin|practice/i, "🎵"],
    [/backpack|school bag|\bpack\b/i, "🎒"], [/lunch|snack|breakfast|dinner/i, "🥪"], [/water the|plants?\b|garden/i, "🪴"], [/vacuum|sweep|mop/i, "🧹"],
    [/soccer|football|baseball|basketball|practice/i, "⚽"], [/shoes|coat|jacket/i, "👟"], [/medicine|vitamin|pill/i, "💊"], [/\b(call|phone|text)\b/i, "📞"],
  ];
  const ICON_CHOICES = ["🪥", "🛏️", "🛁", "📚", "🐕", "🐈", "🐠", "🗑️", "🍽️", "🧺", "🧸", "🎵", "🎒", "🥪", "🪴", "🧹", "⚽", "👟", "💊", "📞", "⭐", "✏️"];
  function guessIcon(title) { const hit = ICONS.find(([re]) => re.test(String(title || ""))); return hit ? hit[1] : null; }

  return { parse, describeRepeat, fmtTime, fmtDate, guessIcon, ICON_CHOICES };
});
