/*
 * inbox.js - the inbox automation's store and rules (roadmap B.5, 2026-10-24). Alex only.
 *
 * Twice a day the household assistant's runner (C:\Apps\Assistant\runner) reads Alex's Gmail with READ-ONLY tools and reports
 * what it found. The hub never trusts that: every item is validated here against its kind (unknown kinds, odd fields, links that
 * are not Gmail are dropped), de-duplicated, and stored as a SUGGESTION. Nothing is written into an app until Alex taps Add, and
 * Add re-reads the suggestion from this store, so the browser never supplies what gets written.
 *
 *   store:   data/inbox.json  { items: [...], scan: {...} }   (atomic writes)
 *   runner:  POST /_hub/inbox/runner/claim | /results         (X-Runner-Token = data/inbox-runner-token.txt, made on first use)
 *   Alex:     GET /_hub/inbox, POST /_hub/inbox/scan-now, /:id/apply, /:id/unapply, /:id/dismiss, /:id/restore
 *
 * A kind is either an APPLY kind (Add writes one record into an app, with an undo) or an OPEN kind (a link: the email, or a
 * prefilled form in the app). Either way Today shows it as an item for Alex.
 */
const crypto = require("crypto");
const fs = require("fs");
const viewerSign = require("./viewersign");   // CR-8: signed viewer
const path = require("path");

const EVERY_HOURS = Number(process.env.INBOX_EVERY_HOURS || 12);
const RETRY_HOURS = 1;
const INITIAL_DAYS = 21;
const STALE_CLAIM_MS = 30 * 60 * 1000;
const MAX_PER_SCAN = 25;
const MAX_ITEMS = 300;
const DAY = 864e5;

const text = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !Number.isNaN(Date.parse(v)) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v ? String(v) : null);
const cents = (v) => { const n = Number(v); return v != null && v !== "" && Number.isFinite(n) && n >= 0 && n <= 5e6 ? Math.round(n * 100) : null; };
const money = (c) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shiftDay = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
// A trip made from a booking: "Boston, Feb 2027" from "50 Park Plaza, Boston, MA 02116", the booking's own dates, status planning.
function newTripFrom(d, s) {
  const m = /,\s*([^,]+?),\s*([A-Z]{2})\b[^,]*$/.exec(d.address || "");
  const place = m ? m[1].trim() : d.title;
  const start = d.starts_at.slice(0, 10), end = d.ends_at && d.ends_at.slice(0, 10) >= start ? d.ends_at.slice(0, 10) : start;
  const month = new Date(`${start}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", year: "numeric" });
  return { name: text(`${place}, ${month}`, 80), destination: m ? `${m[1].trim()}, ${m[2]}` : null, start_on: start, end_on: end, status: "planning",
    notes: `Made from the ${d.title} confirmation email of ${s.date || "unknown date"}.` };
}
const gmailUrl = (v) => { const s = String(v || "").trim(); return /^https:\/\/mail\.google\.com\/[^\s"<>]+$/.test(s) && s.length < 600 ? s : null; };

const hm12 = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
// Google Calendar's "create event" page. Times are floating local (ctz); all-day ends the next day (the end date is exclusive).
function calendarUrl(d) {
  const ymd = (iso) => iso.replace(/-/g, "");
  let dates;
  if (!d.start) dates = `${ymd(d.date)}/${ymd(new Date(Date.parse(d.date + "T00:00:00Z") + DAY).toISOString().slice(0, 10))}`;
  else {
    const t = (hhmm) => hhmm.replace(":", "") + "00";
    const endHm = d.end || (Number(d.start.slice(0, 2)) >= 23 ? "23:59" : `${String(Number(d.start.slice(0, 2)) + 1).padStart(2, "0")}:${d.start.slice(3)}`);   // an hour, but never past the day or zero-length
    dates = `${ymd(d.date)}T${t(d.start)}/${ymd(d.date)}T${t(endHm)}`;
  }
  const q = new URLSearchParams({ action: "TEMPLATE", text: d.title, dates, ctz: "America/Chicago" });
  if (d.location) q.set("location", d.location);
  if (d.note) q.set("details", d.note);
  return `https://calendar.google.com/calendar/render?${q}`;
}

// ---------------------------------------------------------------- the kinds
// clean(data) -> the stored fields, or null to drop. topic(data) -> what "the same thing" means, so it is never suggested twice.
const KINDS = {
  remodel_invoice: {
    label: "Lee's invoice",
    clean: (d) => {
      const no = typeof d.invoice_no === "string" ? d.invoice_no.trim() : "";
      if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{0,22}$/.test(no)) return null;
      return { invoice_no: no, amount_cents: cents(d.amount) };
    },
    topic: (d) => `invoice:${d.invoice_no.toLowerCase()}`,
    title: (d) => `Lee's invoice ${d.invoice_no}${d.amount_cents != null ? `: ${money(d.amount_cents)}` : ""}`,
    detail: (d) => `The email's total is not always the amount due (the PDF has the real one). Add it as a pending payment in Remodel, then fix the amount there.`,
    apply: (d, s) => d.amount_cents == null ? null : ({
      app: "remodel", method: "POST", path: "/api/payments",
      body: { payee: "Lee's", ref: `Invoice ${d.invoice_no}`, amount_cents: d.amount_cents, status: "pending", paid_on: null,
        notes: `From the invoice email of ${s.date || "unknown date"} (QuickBooks). The email's total may not be the amount due: check the PDF.` },
      undo: (id) => ({ method: "DELETE", path: `/api/payments/${encodeURIComponent(id)}` }), done: "Added as a pending payment",
    }),
    open: (d, s) => s.view_url,
  },
  remodel_estimate: {
    label: "Lee's estimate",
    clean: (d) => { const no = text(d.estimate_no, 24); return /^[A-Za-z0-9][A-Za-z0-9 _-]{0,22}$/.test(no) ? { estimate_no: no, amount_cents: cents(d.amount) } : null; },
    topic: (d) => `estimate:${d.estimate_no.toLowerCase()}:${d.amount_cents ?? "x"}`,
    title: (d) => `Lee's estimate ${d.estimate_no}${d.amount_cents != null ? `: ${money(d.amount_cents)}` : ""}`,
    detail: () => "A new or revised estimate. Check it against the Remodel's money; the contract total may have changed.",
    open: (d, s) => s.view_url,
  },
  remodel_schedule: {
    label: "Lee's schedule",
    clean: (d) => ({ filename: text(d.filename, 120) || null, attachments: (Array.isArray(d.attachments) ? d.attachments : []).map((a) => text(a, 120)).filter(Boolean).slice(0, 5) }),
    topic: (d, s) => `schedule:${s.source_key}`,
    title: () => "Lee's sent a schedule",
    detail: (d) => `${d.filename ? `${d.filename}: ` : ""}the dates are in the attachment, which the inbox reader cannot open. Download it from the email, then use Import schedule on Remodel's Schedule tab.`,
    open: (d, s) => s.view_url,
  },
  // A confirmation for a flight, stay, rental car, reservation or tour. Add finds the trip whose dates cover it (Trips' /api/state) and
  // adds a booking there; if no trip covers the date it says so and writes nothing.
  trip_booking: {
    label: "Booking",
    clean: (d) => {
      const kind = ["flight", "lodging", "car", "activity", "dining", "other"].includes(d.kind) ? d.kind : "other";
      const title = text(d.title, 120);
      const starts_at = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(String(d.starts_at || "")) && isoDate(String(d.starts_at).slice(0, 10)) ? String(d.starts_at) : null;
      if (!title || !starts_at) return null;
      const ends_at = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(String(d.ends_at || "")) && isoDate(String(d.ends_at).slice(0, 10)) ? String(d.ends_at) : null;
      const conf = String(d.confirmation || "").trim().toUpperCase();
      const cost = Number(d.cost);
      return { kind, title, provider: text(d.provider, 60) || null, confirmation: /^[A-Z0-9-]{4,16}$/.test(conf) ? conf : null, starts_at, ends_at, address: text(d.address, 160) || null,
        cost: d.cost != null && d.cost !== "" && Number.isFinite(cost) && cost >= 0 && cost <= 1e6 ? Math.round(cost * 100) / 100 : null };
    },
    topic: (d) => `booking:${d.confirmation ? d.confirmation.toLowerCase() : `${d.title.toLowerCase()}@${d.starts_at}`}`,
    title: (d) => d.title,
    detail: (d) => `${[d.provider, d.starts_at.replace("T", " "), d.confirmation ? `conf ${d.confirmation}` : null, d.cost != null ? money(Math.round(d.cost * 100)) : null].filter(Boolean).join(" · ")}. Add puts it on the trip whose dates cover it.`,
    // opts.new_trip ("Add + new trip"): when no trip covers the date, make one from the booking first; Undo then deletes that trip,
    // which takes the booking with it (ON DELETE CASCADE in Trips). A trip that already covers the date is always used instead.
    prepare: async (d, s, { get, post, opts }) => {
      const j = await get("trips", "/api/state");
      if (!j.ok) return { status: 503, error: "Trips did not answer." };
      const day = d.starts_at.slice(0, 10);
      const near = (t) => Math.abs((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${t.start_on}T12:00:00Z`)) / 864e5);
      const cover = (j.body.trips || []).filter((t) => t.start_on && t.end_on && day >= shiftDay(t.start_on, -1) && day <= shiftDay(t.end_on, 1)).sort((a, b) => near(a) - near(b));
      if (cover.length) return { trip: cover[0] };
      if (!opts.new_trip) return { status: 409, error: `No trip covers ${day}. Press "Add + new trip" to make one from this booking, or add the trip in Trips first.` };
      const t = newTripFrom(d, s);
      const r = await post("trips", "/api/trips", t);
      if (!r.ok || r.body.id == null) return { status: 502, error: `Trips could not make the trip: ${text(r.body.error || "no answer", 120)}` };
      return { trip: { id: r.body.id, name: t.name }, created_trip: r.body.id };
    },
    apply: (d, s, x) => ({
      app: "trips", method: "POST", path: `/api/trips/${Number(x.trip.id)}/bookings`,
      body: { kind: d.kind, title: d.title, provider: d.provider, confirmation: d.confirmation, starts_at: d.starts_at, ends_at: d.ends_at, address: d.address, cost: d.cost,
        notes: `From the confirmation email of ${s.date || "unknown date"}: check it against the email.` },
      undo: (id) => ({ method: "DELETE", path: `/api/bookings/${encodeURIComponent(id)}` }), done: `Added to ${x.trip.name}`,
    }),
    open: (d, s) => s.view_url,
  },

  // A purchase receipt for something durable (appliance, electronics, tools, furniture). Add makes a House inventory item; warranty and
  // serial number are for the person to fill in from the paperwork.
  house_purchase: {
    label: "Purchase",
    clean: (d) => {
      const name = text(d.name, 100);
      if (!name) return null;
      const category = ["Appliance", "Electronics", "HVAC", "Plumbing", "Tools", "Furniture", "Outdoor", "Other"].includes(d.category) ? d.category : "Other";
      const price = Number(d.price);
      return { name, category, brand: text(d.brand, 40) || null, model: text(d.model, 60) || null, vendor: text(d.vendor, 60) || null,
        price: d.price != null && d.price !== "" && Number.isFinite(price) && price >= 0 && price <= 1e6 ? Math.round(price * 100) / 100 : null, purchased_on: isoDate(d.purchased_on) };
    },
    topic: (d, s) => `purchase:${d.name.toLowerCase()}:${d.purchased_on || s.date || "x"}`,
    title: (d) => `${d.name}${d.price != null ? `: $${d.price.toFixed(2)}` : ""}`,
    detail: (d) => `${[d.vendor, d.purchased_on, d.model ? `model ${d.model}` : null].filter(Boolean).join(" · ")}. Add puts it in House's inventory; add the serial number and warranty there.`,
    apply: (d, s) => ({
      app: "house", method: "POST", path: "/api/items",
      body: { name: d.name, category: d.category, brand: d.brand, model: d.model, vendor: d.vendor, price: d.price, purchased_on: d.purchased_on, notes: `From the order email of ${s.date || "unknown date"}.` },
      undo: (id) => ({ method: "DELETE", path: `/api/items/${encodeURIComponent(id)}` }), done: "Added to the home inventory",
    }),
    open: (d, s) => s.view_url,
  },
  // A dated event in an email (school notice, appointment, a game, an RSVP). The hub's Google access is read-only, so "Add" is a link:
  // Google Calendar's own "create event" page with everything filled in, where Alex picks the calendar and saves.
  calendar_event: {
    label: "Event",
    clean: (d) => {
      const title = text(d.title, 100), date = isoDate(d.date);
      if (!title || !date) return null;
      const hm = (v) => { const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? "").trim()); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null; };
      const start = hm(d.start);
      let end = start ? hm(d.end) : null;
      if (end && end <= start) end = null;
      return { title, date, start, end, location: text(d.location, 120) || null, note: text(d.note, 200) || null };
    },
    topic: (d) => `event:${d.title.toLowerCase()}:${d.date}`,
    title: (d) => `${d.title}, ${new Date(d.date + "T12:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" })}${d.start ? ` ${hm12(d.start)}` : ""}`,
    detail: (d, s) => `${[d.location, d.note].filter(Boolean).join(" · ") || s.subject || "From an email"}. Opens Google Calendar with it filled in: pick the calendar and save.`,
    open: (d) => calendarUrl(d),
  },
  // "Payment confirmation: Invoice #45371" from QuickBooks. The amount here IS what was paid (unlike the invoice email's total). Add settles the
  // pending payment for that invoice in Remodel (cleared, dated, amount corrected), or books a cleared one if the invoice was never added.
  remodel_payment: {
    label: "Lee's payment",
    clean: (d) => {
      const no = typeof d.invoice_no === "string" ? d.invoice_no.trim().replace(/^#/, "") : "";
      if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{0,22}$/.test(no)) return null;
      return { invoice_no: no, amount_cents: cents(d.amount), paid_on: isoDate(d.paid_on) };
    },
    topic: (d) => `payment:${d.invoice_no.toLowerCase()}`,
    title: (d) => `Paid Lee's invoice ${d.invoice_no}${d.amount_cents != null ? `: ${money(d.amount_cents)}` : ""}`,
    detail: (d) => `A payment confirmation${d.paid_on ? ` dated ${d.paid_on}` : ""}. Add marks the invoice paid in Remodel (settles the pending payment, or books one).`,
    prepare: async (d, s, { get }) => {
      const j = await get("remodel", "/api/state");
      if (!j.ok) return { status: 503, error: "Remodel did not answer." };
      const ref = `invoice ${d.invoice_no}`.toLowerCase();
      const mine = (j.body.payments || []).filter((p) => String(p.ref || "").trim().toLowerCase() === ref && p.status !== "excluded");
      if (mine.some((p) => p.status === "cleared")) return { status: 409, error: `Invoice ${d.invoice_no} is already marked paid in Remodel.` };
      const pending = mine.find((p) => p.status === "pending") || null;
      if (!pending && d.amount_cents == null) return { status: 409, error: "The email shows no amount, and Remodel has no pending payment for this invoice. Add it in Remodel by hand." };
      return { pending };
    },
    apply: (d, s, x) => {
      const paid_on = d.paid_on || s.date || null;
      if (x.pending) {
        const p = x.pending;
        return { app: "remodel", method: "PUT", path: `/api/payments/${encodeURIComponent(p.id)}`, ref: p.id,
          body: { status: "cleared", paid_on, ...(d.amount_cents != null ? { amount_cents: d.amount_cents } : {}), notes: `${p.notes ? p.notes + " " : ""}Marked paid from the payment confirmation email of ${s.date || "unknown date"}.`.slice(0, 400) },
          undo: () => ({ method: "PUT", path: `/api/payments/${encodeURIComponent(p.id)}`, body: { status: "pending", paid_on: null, amount_cents: p.amount_cents, notes: p.notes || null } }),
          done: "Marked paid in Remodel" };
      }
      return { app: "remodel", method: "POST", path: "/api/payments",
        body: { payee: "Lee's", ref: `Invoice ${d.invoice_no}`, amount_cents: d.amount_cents, status: "cleared", paid_on, notes: `From the payment confirmation email of ${s.date || "unknown date"}.` },
        undo: (id) => ({ method: "DELETE", path: `/api/payments/${encodeURIComponent(id)}` }), done: "Added as a paid payment in Remodel" };
    },
    open: (d, s) => s.view_url,
  },

  // A renewal / due notice for a car: Texas registration, inspection, insurance, toll tag. Add sets the due date on that vehicle's renewal of the
  // same kind, or makes one. Which car comes from the make in the email; no clear match means nothing is written.
  vehicle_renewal: {
    label: "Vehicle renewal",
    clean: (d) => {
      const kind = ["registration", "inspection", "insurance", "toll", "other"].includes(d.kind) ? d.kind : null;
      const due_on = isoDate(d.due_date);
      if (!kind || !due_on) return null;
      const veh = text(d.vehicle, 60) || null;
      return { kind, due_on, vehicle: veh, name: text(d.title, 60) || null, amount: cents(d.amount) != null ? cents(d.amount) / 100 : null };
    },
    topic: (d) => `vrenew:${d.kind}:${(d.vehicle || "").toLowerCase()}:${d.due_on}`,
    title: (d) => `${d.name || { registration: "Registration", inspection: "Inspection", insurance: "Insurance", toll: "Toll tag", other: "Renewal" }[d.kind]} due ${d.due_on}${d.vehicle ? ` (${d.vehicle})` : ""}`,
    detail: (d) => `Add sets this due date on the ${d.vehicle ? d.vehicle : "matching vehicle"} in Vehicles${d.amount != null ? ` (about $${d.amount.toFixed(2)})` : ""}.`,
    prepare: async (d, s, { get }) => {
      const list = await get("vehicles", "/api/vehicles");
      if (!list.ok || !Array.isArray(list.body)) return { status: 503, error: "Vehicles did not answer." };
      const hint = `${d.vehicle || ""} ${s.subject || ""}`.toLowerCase();
      const hit = list.body.filter((v) => String(v.name || "").toLowerCase().split(/\s+/).filter((w) => w.length > 3).some((w) => hint.includes(w))
        || (/jeep|wrangler|4xe/.test(hint) && /wrangler|jeep/i.test(v.name || "")) || (/kia|telluride/.test(hint) && /telluride|kia/i.test(v.name || "")));
      const v = hit.length === 1 ? hit[0] : list.body.length === 1 ? list.body[0] : null;
      if (!v) return { status: 409, error: "The email does not say which vehicle. Add the renewal in Vehicles by hand." };
      const full = await get("vehicles", `/api/vehicles/${encodeURIComponent(v.id)}`);
      const same = full.ok ? (full.body.renewals || []).find((r) => r.kind === d.kind) : null;
      if (same && same.due_on === d.due_on) return { status: 409, error: `${v.name} already has this ${d.kind} date.` };
      return { vehicle: v, same: same || null };
    },
    apply: (d, s, x) => {
      if (x.same) {
        const r = x.same;
        return { app: "vehicles", method: "PATCH", path: `/api/renewals/${encodeURIComponent(r.id)}`, ref: r.id, body: { due_on: d.due_on },
          undo: () => ({ method: "PATCH", path: `/api/renewals/${encodeURIComponent(r.id)}`, body: { due_on: r.due_on } }), done: `${x.vehicle.name}: due date updated` };
      }
      return { app: "vehicles", method: "POST", path: "/api/renewals",
        body: { vehicle_id: x.vehicle.id, kind: d.kind, name: d.name || { registration: "Registration", inspection: "Inspection", insurance: "Insurance", toll: "Toll tag", other: "Renewal" }[d.kind], due_on: d.due_on, every_months: d.kind === "other" ? null : 12, cost: d.amount, notes: `From the notice email of ${s.date || "unknown date"}.` },
        undo: (id) => ({ method: "DELETE", path: `/api/renewals/${encodeURIComponent(id)}` }), done: `Added to ${x.vehicle.name}` };
    },
    open: (d, s) => s.view_url,
  },

  // An invoice from a home-service company (AC / heating / plumbing...). The email is often just "invoice attached" with the PDF as the only detail,
  // so Add logs the visit on the upkeep task that fits what the email says (or, for an AC / heating company, the HVAC tune-up) as done on the invoice
  // date, and the note says to check the PDF. No fitting task means nothing is written.
  house_service: {
    label: "Home service",
    clean: (d) => {
      const vendor = text(d.vendor, 60), date = isoDate(d.date);
      if (!vendor || !date) return null;
      const no = String(d.invoice_no || "").trim().replace(/^#/, "");
      return { vendor, date, invoice_no: /^[A-Za-z0-9-]{3,24}$/.test(no) ? no : null, work: text(d.work, 100) || null, repair: d.repair === true, amount: cents(d.amount) != null ? cents(d.amount) / 100 : null };
    },
    topic: (d) => `service:${d.vendor.toLowerCase()}:${d.invoice_no || d.date}`,
    title: (d) => `${d.vendor}: ${d.repair ? "repair" : "service"} ${d.date}${d.amount != null ? `, $${d.amount.toFixed(2)}` : ""}`,
    detail: (d) => d.repair
      ? `${d.work ? d.work + ". " : ""}Add writes it into the notes of the matching thing in House (with the invoice number). Check the invoice for the warranty.`
      : `${d.work ? d.work + ". " : ""}Add logs it in House's upkeep history as done on ${d.date}${d.invoice_no ? ` (invoice ${d.invoice_no})` : ""}. Check the invoice PDF for what was actually done.`,
    prepare: async (d, s, { get }) => {
      const words = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !["replace", "replaced", "check", "clean", "test", "unit", "system"].includes(w)));
      const want = words(d.work || "");
      const best = (rows, label) => { let top = null, score = 0; for (const r of rows) { const n = [...words(label(r))].filter((w) => want.has(w)).length; if (n > score) { top = r; score = n; } } return top; };
      const isAc = /air|hvac|heating|cooling|a\/c/i.test(d.vendor) || /\b(hvac|a\/c|compressor|furnace|condenser|air handler|coil)\b/i.test(d.work || "");
      if (d.repair) {          // a repair is not upkeep: it goes in the notes of the thing that was fixed
        const j = await get("house", "/api/items");
        if (!j.ok || !Array.isArray(j.body)) return { status: 503, error: "House did not answer." };
        const live = j.body.filter((x) => !x.retired_on);
        const item = best(live, (x) => `${x.name} ${x.brand || ""}`) || (isAc ? live.find((x) => /^hvac system$/i.test(x.name)) || live.find((x) => x.category === "HVAC") : null);
        if (!item) return { status: 409, error: "No thing in House fits this repair. Add a note by hand." };
        return { item };
      }
      const j = await get("house", "/api/tasks");
      if (!j.ok || !Array.isArray(j.body)) return { status: 503, error: "House did not answer." };
      const live = j.body.filter((x) => x.active);
      const task = best(live, (t) => `${t.title} ${t.item_name || ""}`) || (isAc ? live.find((x) => /hvac tune-up/i.test(x.title)) : null);
      if (!task) return { status: 409, error: "No upkeep task fits this visit. Log it by hand in House." };
      return { task };
    },
    apply: (d, s, x) => {
      const note = `${d.vendor}${d.invoice_no ? ` invoice ${d.invoice_no}` : ""}, from the email of ${s.date || "unknown date"}: check the PDF for what was done.`;
      if (x.item) {
        const it = x.item, old = it.notes || null;
        const line = `${d.date}: ${d.vendor}${d.work ? `: ${d.work}` : ""}${d.invoice_no ? ` (invoice ${d.invoice_no})` : ""}${d.amount != null ? `, $${d.amount.toFixed(2)}` : ""}. Check the invoice for the warranty.`;
        return { app: "house", method: "PUT", path: `/api/items/${Number(it.id)}`, ref: it.id, body: { notes: (old ? old + "\n" : "") + line },
          undo: () => ({ method: "PUT", path: `/api/items/${Number(it.id)}`, body: { notes: old } }), done: `Noted on "${it.name}"` };
      }
      return { app: "house", method: "POST", path: `/api/tasks/${Number(x.task.id)}/done`, body: { done_on: d.date, cost: d.amount, notes: note },
        undo: (id) => ({ method: "DELETE", path: `/api/completions/${encodeURIComponent(id)}` }), done: `Logged on "${x.task.title}"` };
    },
    open: (d, s) => s.view_url,
  },

  // A vet reminder (vaccination, treatment, checkup). Add puts a reminder on that pet in House; a pet House does not know yet is made first,
  // and Undo then deletes the pet (its reminder goes with it).
  pet_reminder: {
    label: "Pet reminder",
    clean: (d) => {
      const pet = text(d.pet, 40), title = text(d.title, 80), due_on = isoDate(d.due_date);
      if (!pet || !title || !due_on) return null;
      return { pet, title, due_on, kind: ["vaccine", "medication", "visit", "grooming", "other"].includes(d.kind) ? d.kind : "other", vet: text(d.vet, 80) || null, species: ["Dog", "Cat", "Other"].includes(d.species) ? d.species : null };
    },
    topic: (d) => `pet:${d.pet.toLowerCase()}:${d.title.toLowerCase()}:${d.due_on}`,
    title: (d) => `${d.pet}: ${d.title}, due ${d.due_on}`,
    detail: (d) => `${[d.vet, d.kind].filter(Boolean).join(" · ")}. Add puts it on ${d.pet}'s reminders in House.`,
    prepare: async (d, s, { get, post }) => {
      const j = await get("house", "/api/pets");
      if (!j.ok || !Array.isArray(j.body.pets)) return { status: 503, error: "House did not answer." };
      let pet = j.body.pets.find((p) => p.name.toLowerCase() === d.pet.toLowerCase()) || null;
      if (pet && (pet.reminders || []).some((r) => r.due_on === d.due_on && r.title.toLowerCase() === d.title.toLowerCase())) return { status: 409, error: `${pet.name} already has that reminder.` };
      if (pet) return { pet };
      const r = await post("house", "/api/pets", { name: d.pet, species: d.species || "Dog", vet: d.vet, notes: `Made from a vet email of ${s.date || "unknown date"}: fill in breed and birthday.` });
      if (!r.ok || r.body.id == null) return { status: 502, error: `House could not add ${d.pet}: ${text(r.body.error || "no answer", 120)}` };
      return { pet: { id: r.body.id, name: d.pet }, made: { app: "house", method: "DELETE", path: `/api/pets/${encodeURIComponent(r.body.id)}` } };
    },
    apply: (d, s, x) => ({
      app: "house", method: "POST", path: "/api/pet-reminders",
      body: { pet_id: x.pet.id, title: d.title, kind: d.kind, due_on: d.due_on, every_months: d.kind === "vaccine" ? 12 : null, notes: `From the vet's email of ${s.date || "unknown date"}.${d.vet ? ` ${d.vet}.` : ""}` },
      undo: (id) => ({ method: "DELETE", path: `/api/pet-reminders/${encodeURIComponent(id)}` }), done: `Added to ${x.pet.name}`,
    }),
    open: (d, s) => s.view_url,
  },
  subscription: {
    label: "Subscription",
    clean: (d) => {
      const name = text(d.name, 60);
      if (!name) return null;
      const cycle = ["weekly", "monthly", "quarterly", "yearly"].includes(d.cycle) ? d.cycle : null;
      return { name, amount: cents(d.amount) != null ? cents(d.amount) / 100 : null, cycle, next_renewal: isoDate(d.next_renewal), card: text(d.card, 40) || null };
    },
    topic: (d) => `subscription:${d.name.toLowerCase()}`,
    title: (d) => `${d.name}${d.amount != null ? `: $${d.amount.toFixed(2)}${d.cycle ? ` ${d.cycle}` : ""}` : ""}`,
    detail: (d) => `Looks like a subscription${d.next_renewal ? ` renewing ${d.next_renewal}` : ""}. Opens Ledger's Subscriptions with the form filled in; check it and save.`,
    open: (d) => `/ledger/#/subscriptions?add=${encodeURIComponent(JSON.stringify({ name: d.name, amount: d.amount, cycle: d.cycle || "monthly", next_renewal: d.next_renewal, card: d.card }))}`,
  },
};

function cleanItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind = KINDS[raw.kind] ? raw.kind : null;
  const source_key = /^[A-Za-z0-9_-]{6,40}$/.test(String(raw.source_key || "")) ? String(raw.source_key) : null;
  if (!kind || !source_key) return null;
  const data = KINDS[kind].clean(raw.data && typeof raw.data === "object" ? raw.data : {});
  if (!data) return null;
  const s = { kind, source_key, from: text(raw.from, 120), subject: text(raw.subject, 160), date: isoDate(raw.date), view_url: gmailUrl(raw.view_url), data };
  return { ...s, topic: KINDS[kind].topic(data, s) };
}

// ---------------------------------------------------------------- the store
function createInbox(o = {}) {
  const dir = o.dir || process.env.INBOX_DIR || path.join(__dirname, "..", "data");
  const file = path.join(dir, "inbox.json");
  const tokenFile = o.tokenFile || process.env.INBOX_TOKEN_FILE || path.join(dir, "inbox-runner-token.txt");
  const now = o.now || Date.now;
  const fetchImpl = o.fetchImpl || ((...a) => fetch(...a));
  const appsFn = o.apps || (() => require("./apps"));

  const blank = () => ({ items: [], scan: { last_scan_at: null, last_ok_at: null, last_error: null, next_after: null, in_progress: null, manual: false, last_found: 0 } });
  const read = () => { try { return { ...blank(), ...JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) }; } catch { return blank(); } };
  const write = (st) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
    fs.renameSync(tmp, file);
  };
  const iso = () => new Date(now()).toISOString();

  // ---- the runner's token: made on first use, compared in constant time
  function runnerToken() {
    try { const t = fs.readFileSync(tokenFile, "utf8").trim(); if (t.length >= 32) return t; } catch { /* make one */ }
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
    const t = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(tokenFile, t + "\n", { mode: 0o600 });
    return t;
  }
  function tokenOk(given) {
    if (!given) return false;
    const want = Buffer.from(runnerToken()), got = Buffer.from(String(given).trim());
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  // ---- the runner asks: is a scan due?
  function claim() {
    const st = read(), sc = st.scan, t = now();
    const busy = sc.in_progress && t - Date.parse(sc.in_progress.at) < STALE_CLAIM_MS;
    const due = sc.manual || !sc.next_after || t >= Date.parse(sc.next_after);
    if (busy || !due) return { scan: null };
    const id = crypto.randomBytes(8).toString("hex");
    const since = new Date(sc.last_ok_at ? Date.parse(sc.last_ok_at) - 2 * DAY : t - INITIAL_DAYS * DAY).toISOString().slice(0, 10);
    sc.in_progress = { id, at: iso() }; sc.manual = false; sc.last_scan_at = iso();
    write(st);
    return { scan: { id, since, today: iso().slice(0, 10) } };
  }

  // ---- the runner reports
  function results(body) {
    const st = read(), sc = st.scan;
    if (!sc.in_progress || sc.in_progress.id !== String(body && body.scan_id)) return { ok: false, status: 409, error: "That scan is not the one in progress." };
    sc.in_progress = null;
    if (body.error) {
      sc.last_error = text(body.error, 200);
      sc.next_after = new Date(now() + RETRY_HOURS * 3600e3).toISOString();
      write(st);
      return { ok: true, stored: 0, error: true };
    }
    const known = new Set(st.items.map((i) => i.topic));
    let stored = 0;
    for (const raw of (Array.isArray(body.items) ? body.items : []).slice(0, MAX_PER_SCAN)) {
      const c = cleanItem(raw);
      if (!c || known.has(c.topic)) continue;
      known.add(c.topic);
      st.items.push({ id: crypto.randomBytes(6).toString("hex"), ...c, state: "pending", created_at: iso(), resolved_at: null, resolved_by: null, applied_ref: null });
      stored++;
    }
    if (st.items.length > MAX_ITEMS) st.items = st.items.slice(-MAX_ITEMS);
    sc.last_ok_at = iso(); sc.last_error = null; sc.last_found = stored;
    sc.next_after = new Date(now() + EVERY_HOURS * 3600e3).toISOString();
    write(st);
    return { ok: true, stored };
  }

  const scanNow = () => { const st = read(); st.scan.manual = true; write(st); return { ok: true }; };

  // ---- what Alex sees
  function view(item) {
    const k = KINDS[item.kind];
    const applies = !!(k.apply && (k.prepare ? true : k.apply(item.data, item)));      // a kind with a prepare step is always appliable: it decides when Add is pressed
    return { id: item.id, kind: item.kind, label: k.label, title: k.title(item.data, item), detail: k.detail(item.data, item), state: item.state, date: item.date,
      from: item.from, subject: item.subject, view_url: item.view_url, mode: applies ? "apply" : "open", open: k.open ? k.open(item.data, item) : null, created_at: item.created_at };
  }
  function list() {
    const st = read();
    return { pending: st.items.filter((i) => i.state === "pending").map(view), recent: st.items.filter((i) => i.state !== "pending").slice(-10).reverse().map(view), scan: st.scan };
  }
  function status() {
    const sc = read().scan;
    const ageH = sc.last_ok_at ? Math.round((now() - Date.parse(sc.last_ok_at)) / 3600e3) : null;
    return { last_ok_at: sc.last_ok_at, hours_since_ok: ageH, last_error: sc.last_error, in_progress: !!sc.in_progress, manual: sc.manual, last_found: sc.last_found,
      stale: ageH != null ? ageH > EVERY_HOURS * 3 : false, never: sc.last_ok_at == null };
  }

  // ---- Today items for Alex: apply kinds get Add + Dismiss buttons; open kinds get a link and a Done tick
  function todayItems(today) {
    return read().items.filter((i) => i.state === "pending" && !(i.kind === "calendar_event" && i.data.date < today)).slice(0, 8).map((i) => {
      const v = view(i);
      const external = v.open && /^https:/.test(v.open);
      const base = { id: i.id, title: v.title, detail: v.detail, due: today, tone: "", link: v.open || "/", external: !!external, app_name: v.label };
      const dismiss = { method: "POST", path: `/_hub/inbox/${i.id}/dismiss`, body: {}, undo: { method: "POST", path: `/_hub/inbox/${i.id}/restore`, body: {} } };
      return v.mode === "apply"
        ? { ...base, actions: [
          { label: "Add", method: "POST", path: `/_hub/inbox/${i.id}/apply`, body: {}, undo: { method: "POST", path: `/_hub/inbox/${i.id}/unapply`, body: {} } },
          ...(i.kind === "trip_booking" ? [{ label: "Add + new trip", method: "POST", path: `/_hub/inbox/${i.id}/apply`, body: { new_trip: true }, undo: { method: "POST", path: `/_hub/inbox/${i.id}/unapply`, body: {} } }] : []),
          { label: "Dismiss", ...dismiss }] }
        : { ...base, actions: [{ label: "Done", ...dismiss }] };
    });
  }

  // ---- Add: re-read the suggestion, build the request here, send it to the app as Alex
  async function apply(id, viewerEmail, opts = {}) {
    const st = read(), it = st.items.find((i) => i.id === id);
    if (!it) return { status: 404, error: "No such suggestion." };
    if (it.state === "applied") return { status: 409, error: "Already added." };
    const def = KINDS[it.kind];
    if (!def.apply) return { status: 400, error: "This one has to be added by hand." };
    // Some kinds first need a look at the app (which trip covers this date?): read as the same person, nothing written.
    let extra = null;
    if (def.prepare) {
      const get = async (key, p) => {
        const a = appsFn().find((x) => x.key === key);
        if (!a) return { ok: false };
        try {
          const rr = await fetchImpl(a.target + p, { headers: viewerSign.headers(viewerEmail), signal: AbortSignal.timeout(8000) });
          return { ok: rr.ok, body: await rr.json().catch(() => ({})) };
        } catch { return { ok: false }; }
      };
      const post = async (key, p, body) => {
        const a = appsFn().find((x) => x.key === key);
        if (!a) return { ok: false, body: {} };
        try {
          const rr = await fetchImpl(a.target + p, { method: "POST", headers: { "content-type": "application/json", ...viewerSign.headers(viewerEmail) }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
          return { ok: rr.ok, body: await rr.json().catch(() => ({})) };
        } catch { return { ok: false, body: {} }; }
      };
      extra = await def.prepare(it.data, it, { get, post, opts: { new_trip: !!opts.new_trip } });
      if (extra.error) return { status: extra.status || 409, error: extra.error };
    }
    const r = def.apply(it.data, it, extra);
    if (!r) return { status: 400, error: "This one has to be added by hand." };
    const app = appsFn().find((a) => a.key === r.app);
    if (!app) return { status: 503, error: `${r.app} is not available.` };
    // A trip made just now for this booking goes again if the booking cannot be added, and is what Undo deletes.
    // (a trip, or a pet, made by the prepare step just now)
    const madeTrip = extra && extra.created_trip != null ? { app: "trips", method: "DELETE", path: `/api/trips/${encodeURIComponent(extra.created_trip)}` } : extra && extra.made ? extra.made : null;
    const madeApp = madeTrip && appsFn().find((a) => a.key === madeTrip.app);
    const dropMade = async () => { if (madeTrip && madeApp) await fetchImpl(madeApp.target + madeTrip.path, { method: "DELETE", headers: viewerSign.headers(viewerEmail), signal: AbortSignal.timeout(8000) }).catch(() => {}); };
    let res, j;
    try {
      res = await fetchImpl(app.target + r.path, { method: r.method, headers: { "content-type": "application/json", ...viewerSign.headers(viewerEmail) }, body: JSON.stringify(r.body), signal: AbortSignal.timeout(8000) });
      j = await res.json().catch(() => ({}));
    } catch { await dropMade(); return { status: 503, error: `${app.name} did not answer.` }; }
    if (!res.ok) { await dropMade(); return { status: 502, error: `${app.name} said: ${text(j.error || res.status, 120)}` }; }
    it.state = "applied"; it.resolved_at = iso(); it.resolved_by = viewerEmail; it.applied_ref = r.ref != null ? String(r.ref) : j.id != null ? String(j.id) : null;     // r.ref: a kind that changes a record that already exists (a PUT answers no id)
    it.undo_call = madeTrip || (it.applied_ref != null ? { app: r.app, ...r.undo(it.applied_ref) } : null);      // fixed now: a later unapply does not depend on looking again
    write(st);
    return { status: 200, id: it.id, ref: it.applied_ref, message: r.done };
  }

  async function unapply(id, viewerEmail) {
    const st = read(), it = st.items.find((i) => i.id === id);
    if (!it || it.state !== "applied") return { status: 404, error: "Nothing to undo." };
    // Items added before undo_call was stored (applied_ref set, no undo_call) work the undo out again from their kind, so Undo never skips the delete.
    let u = it.undo_call || null;
    if (!u && it.applied_ref != null) { const r = KINDS[it.kind] && KINDS[it.kind].apply && KINDS[it.kind].apply(it.data, it); if (r && r.undo) u = { app: r.app, ...r.undo(it.applied_ref) }; }
    const app = u && appsFn().find((a) => a.key === u.app);
    if (u && app) {
      try {
        const headers = { ...viewerSign.headers(viewerEmail), ...(u.body ? { "content-type": "application/json" } : {}) };
        const rr = await fetchImpl(app.target + u.path, { method: u.method, headers, ...(u.body ? { body: JSON.stringify(u.body) } : {}), signal: AbortSignal.timeout(8000) });
        if (!rr.ok && rr.status !== 404) return { status: 502, error: `${app.name} said no (${rr.status}), so it was not undone.` };
      }
      catch { return { status: 503, error: `${app.name} did not answer, so it was not undone.` }; }
    }
    it.state = "pending"; it.resolved_at = null; it.resolved_by = null; it.applied_ref = null; it.undo_call = null;
    write(st);
    return { status: 200 };
  }

  const setState = (id, from, to, by) => {
    const st = read(), it = st.items.find((i) => i.id === id);
    if (!it || it.state !== from) return { status: 404, error: "No such suggestion." };
    it.state = to; it.resolved_at = to === "pending" ? null : iso(); it.resolved_by = to === "pending" ? null : by || null;
    write(st);
    return { status: 200 };
  };
  const dismiss = (id, by) => setState(id, "pending", "dismissed", by);
  const restore = (id) => setState(id, "dismissed", "pending");

  return { KINDS, runnerToken, tokenOk, claim, results, scanNow, list, status, todayItems, apply, unapply, dismiss, restore, _read: read, _write: write };
}

module.exports = { createInbox, inbox: createInbox(), cleanItem, KINDS, text };
