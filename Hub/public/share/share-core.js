/*
 * share-core.js - the plain decisions behind the hub's "Add this photo to..." page (/share/, 2026-12-03). No DOM, so Hub/test/share.test.js
 * runs it in Node; the page (share.js) does the fetching and drawing.
 *
 * Photos come from the Family HQ Android app (Share > Family HQ; build 10): the app keeps the shared photos, opens /share/#photo=<token> and hands
 * them over through window.ParkerApp.sharedPhoto(token, i) only for that one token. In a browser the page offers a plain photo picker instead.
 */
(function (root) {
  "use strict";

  var MAX_PHOTOS = 10;   // the Android app keeps at most this many from one share (Rules.kt ShareRules.MAX_PHOTOS); House allows 10 per entry

  // "#photo=<32 hex>" from the Android app; anything else (a browser visit) is null.
  function tokenFrom(hash) {
    var m = /^#photo=([0-9a-f]{32})$/.exec(String(hash || ""));
    return m ? m[1] : null;
  }

  function when(a, b) {
    if (!a) return "";
    return b && b !== a ? a + " to " + b : a;
  }

  // Trips: on now and coming up first (soonest first), then dateless ones, then past trips (latest first). At most 30.
  function tripChoices(trips, today) {
    var list = (trips || []).filter(function (t) { return t && t.id; });
    var rank = function (t) {
      var end = t.end_on || t.start_on;
      if (!t.start_on) return 1;
      return end >= today ? 0 : 2;
    };
    list.sort(function (a, b) {
      var ra = rank(a), rb = rank(b);
      if (ra !== rb) return ra - rb;
      if (ra === 0) return a.start_on < b.start_on ? -1 : a.start_on > b.start_on ? 1 : a.id - b.id;
      if (ra === 2) return a.start_on > b.start_on ? -1 : a.start_on < b.start_on ? 1 : b.id - a.id;
      return String(a.name).localeCompare(String(b.name));
    });
    return list.slice(0, 30).map(function (t) {
      return { id: t.id, label: t.name || "Trip " + t.id, sub: [t.destination, when(t.start_on, t.end_on)].filter(Boolean).join(" · "), past: rank(t) === 2 };
    });
  }

  // House: active tasks matching the words typed (title or thing), the ones due first as House orders them. At most 40.
  function taskChoices(tasks, query) {
    var words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    return (tasks || []).filter(function (t) {
      if (!t || !t.active) return false;
      var hay = (String(t.title || "") + " " + String(t.item_name || "")).toLowerCase();
      return words.every(function (w) { return hay.indexOf(w) >= 0; });
    }).slice(0, 40).map(function (t) {
      return { id: t.id, label: t.title, sub: [t.item_name, t.last_done ? "last done " + t.last_done : "never logged"].filter(Boolean).join(" · ") };
    });
  }

  // The newest real "done" entry of a task (skipped / estimate entries are not work anyone did), or null.
  function lastDone(history) {
    var list = (history || []).filter(function (c) { return c && (c.kind || "done") === "done"; });
    if (!list.length) return null;
    list.sort(function (a, b) { return a.done_on > b.done_on ? -1 : a.done_on < b.done_on ? 1 : b.id - a.id; });
    var c = list[0];
    return { id: c.id, done_on: c.done_on, photos: (c.photos || []).length };
  }

  // Vehicles: the latest service records first. At most 12.
  function serviceChoices(services) {
    return (services || []).slice().sort(function (a, b) {
      return a.date > b.date ? -1 : a.date < b.date ? 1 : b.id - a.id;
    }).slice(0, 12).map(function (s) {
      return { id: s.id, label: s.title, sub: [s.date, s.shop].filter(Boolean).join(" · ") };
    });
  }

  // How many of n photos fit where `has` are already there and `max` are allowed (never below 0).
  function room(has, max, n) {
    return Math.max(0, Math.min(n, max - (has || 0)));
  }

  // Where each destination's photos go (through the hub, so each app's own access rules decide) and where "Open it" leads afterwards.
  var DEST = {
    trip: {
      upload: function (id, name) { return "/trips/api/photos?trip_id=" + id + "&filename=" + encodeURIComponent(name); },
      open: function (id) { return "/trips/#trip/" + id; },
    },
    done: {   // a House completion (new "done today" or the last time)
      upload: function (id, name) { return "/house/api/completion-photos?completion_id=" + id + "&filename=" + encodeURIComponent(name); },
      open: function () { return "/house/#upkeep"; },
    },
    cover: {
      upload: function (id, name) { return "/vehicles/api/covers?vehicle_id=" + id + "&filename=" + encodeURIComponent(name); },
      open: function (id) { return "/vehicles/#now/" + id; },
    },
    service: {   // id = service record; open needs the vehicle
      upload: function (id, name) { return "/vehicles/api/files?service_id=" + id + "&filename=" + encodeURIComponent(name); },
      open: function (id, vehicleId) { return "/vehicles/#service/" + vehicleId; },
    },
  };

  // The thank-you line after an upload.
  function doneText(sent, failed, where) {
    if (!sent) return failed ? "The photo didn't upload." : "Nothing was added.";
    var what = sent === 1 ? "1 photo" : sent + " photos";
    return what + " added to " + where + (failed ? " (" + failed + " didn't upload)" : "") + ".";
  }

  var api = { MAX_PHOTOS: MAX_PHOTOS, tokenFrom: tokenFrom, tripChoices: tripChoices, taskChoices: taskChoices, lastDone: lastDone, serviceChoices: serviceChoices, room: room, DEST: DEST, doneText: doneText };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ShareCore = api;
})(this);
