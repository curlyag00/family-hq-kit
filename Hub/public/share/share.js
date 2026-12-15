/*
 * share.js - the hub's "Add photos" page (/share/, 2026-12-03): photos shared from the phone (Family HQ app, build 10) or picked here go to a
 * trip, a House task or a vehicle. Every upload uses that app's own photo route through the hub (Trips api/photos, House api/completion-photos,
 * Vehicles api/covers and api/files), so each app's own rules decide who may add what: Trips and Vehicles Alex + Sam, House the household.
 * A destination whose list answers anything but 200 is simply not offered. Plain decisions live in share-core.js (tested in Hub/test/share.test.js).
 */
(function () {
  "use strict";
  var C = window.ShareCore;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var token = C.tokenFrom(location.hash);
  var files = [];
  var lists = {};   // trip / house / vehicles -> data, once loaded (null = not offered)
  var today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

  function say(t) { $("msg").textContent = t || ""; }

  async function getJson(url) {
    try {
      var r = await fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { return null; }
  }
  async function postJson(url, body) {
    var r = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body || {}) });
    var j = null; try { j = await r.json(); } catch (e) { /* no body */ }
    if (!r.ok) throw new Error((j && j.error) || "That didn't work (" + r.status + ").");
    return j;
  }

  // ---- the photos: from the Android app (one-time token) or from the picker
  async function fromApp() {
    var app = window.ParkerApp;
    if (!token || !app || typeof app.sharedPhotoCount !== "function") return [];
    var n = Math.min(C.MAX_PHOTOS, Number(app.sharedPhotoCount(token)) || 0), out = [];
    for (var i = 0; i < n; i++) {
      var url = app.sharedPhoto(token, i);
      if (!url || url.indexOf("data:image/") !== 0) continue;
      var blob = await (await fetch(url)).blob();
      out.push(new File([blob], "shared-" + (i + 1) + ".jpg", { type: blob.type || "image/jpeg" }));
    }
    return out;
  }
  function finishShare() {
    try { if (token && window.ParkerApp && window.ParkerApp.sharedPhotosDone) window.ParkerApp.sharedPhotosDone(token); } catch (e) { /* older app */ }
  }

  function drawThumbs() {
    $("thumbs").innerHTML = "";
    files.forEach(function (f) {
      var img = document.createElement("img");
      img.alt = "";
      img.src = URL.createObjectURL(f);
      $("thumbs").appendChild(img);
    });
  }

  function drawPicker() {
    $("pick").innerHTML = "";
    if (token && files.length) return;
    if (token && !files.length) say("The photo didn't come through from the app. Pick it again here.");
    $("pick").appendChild(familyPhotos.picker({ chooseLabel: files.length ? "Choose other photos" : "Choose photos", onFiles: function (fs) {
      files = fs.filter(function (f) { return /^image\//.test(f.type || "") || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.name || ""); }).slice(0, C.MAX_PHOTOS);
      if (fs.length > C.MAX_PHOTOS) familyUI.toast("Only the first " + C.MAX_PHOTOS + " photos are used.");
      say("");
      drawThumbs(); drawPicker(); home();
    } }));
  }

  // ---- steps
  function step(title, html, back) {
    $("step").innerHTML = (title ? '<div class="step-head">' + (back ? '<button class="back" id="back" type="button" aria-label="Back">←</button>' : "") + "<h2>" + esc(title) + "</h2></div>" : "") + html;
    if (back) $("back").onclick = back;
  }
  function choiceHtml(c, attr) {
    return '<button type="button" class="choice' + (c.past ? " past" : "") + '" ' + attr + "><b>" + esc(c.label) + "</b>" + (c.sub ? "<span>" + esc(c.sub) + "</span>" : "") + "</button>";
  }
  function onChoices(sel, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(sel), function (b) { b.onclick = function () { fn(b); }; });
  }

  function home() {
    say("");
    if (!files.length) { step("", ""); return; }
    var opts = [];
    if (lists.trips) opts.push('<button type="button" class="choice big" data-go="trip"><b>🧳 A trip</b><span>Its photo strip on the Plan tab</span></button>');
    if (lists.tasks) opts.push('<button type="button" class="choice big" data-go="house"><b>🏠 A House task</b><span>Done today, or the last time it was done</span></button>');
    if (lists.vehicles) opts.push('<button type="button" class="choice big" data-go="vehicle"><b>🚗 A vehicle</b><span>Its picture, or a service record</span></button>');
    if (!opts.length) { step("Add " + (files.length === 1 ? "this photo" : "these photos") + " to…", '<p class="muted">Nothing here can take photos for you. Trips and Vehicles are for Alex and Sam; House is for the household.</p>'); return; }
    step("Add " + (files.length === 1 ? "this photo" : "these " + files.length + " photos") + " to…", '<div class="choices">' + opts.join("") + "</div>");
    onChoices("[data-go]", function (b) { ({ trip: trips, house: tasks, vehicle: vehicles })[b.dataset.go](); });
  }

  function trips() {
    var list = C.tripChoices(lists.trips.trips, today);
    step("Which trip?", list.length ? '<div class="choices">' + list.map(function (c) { return choiceHtml(c, 'data-id="' + c.id + '"'); }).join("") + "</div>" : '<p class="muted">No trips yet. Make one in Trips first.</p>', home);
    onChoices("[data-id]", async function (b) {
      var id = Number(b.dataset.id), t = list.find(function (x) { return x.id === id; });
      var full = await getJson("/trips/api/trips/" + id);
      var max = (full && full.photos_max) || 100, has = full && full.photos ? full.photos.length : 0;
      send("trip", id, null, t.label, C.room(has, max, files.length));
    });
  }

  function tasks(q) {
    var list = C.taskChoices(lists.tasks, q);
    step("Which House task?", '<input class="find" id="find" type="search" placeholder="Find a task or a thing" aria-label="Find a task" value="' + esc(q || "") + '">' +
      '<div class="choices" id="tasklist">' + list.map(function (c) { return choiceHtml(c, 'data-id="' + c.id + '"'); }).join("") + "</div>" + (list.length ? "" : '<p class="muted">No task matches.</p>'), home);
    var f = $("find");
    f.oninput = function () { var pos = f.selectionStart; tasks(f.value); var g = $("find"); g.focus(); try { g.setSelectionRange(pos, pos); } catch (e) { /* search inputs */ } };
    onChoices("#tasklist [data-id]", function (b) { task(list.find(function (x) { return x.id === Number(b.dataset.id); }), q); });
  }

  async function task(t, q) {
    var hist = await getJson("/house/api/tasks/" + t.id + "/history");
    var last = C.lastDone(hist);
    var html = '<div class="choices"><button type="button" class="choice big" id="donenow"><b>✓ Done today, with ' + (files.length === 1 ? "this photo" : "these photos") + "</b><span>Logs " + esc(t.label) + " as done today</span></button>";
    if (last) html += '<button type="button" class="choice big" id="addlast"><b>Add to the last time</b><span>Done on ' + esc(last.done_on) + (last.photos ? " · " + last.photos + " photo" + (last.photos === 1 ? "" : "s") + " already" : "") + "</span></button>";
    step(t.label, html + "</div>", function () { tasks(q); });
    $("donenow").onclick = async function () {
      this.disabled = true;
      try {
        var r = await postJson("/house/api/tasks/" + t.id + "/done", {});
        send("done", r.id, null, t.label + " (done today)", C.room(0, 10, files.length));
      } catch (e) { this.disabled = false; say(e.message); }
    };
    if (last) $("addlast").onclick = function () { send("done", last.id, null, t.label + " (" + last.done_on + ")", C.room(last.photos, 10, files.length)); };
  }

  function vehicles() {
    var list = lists.vehicles;
    if (list.length === 1) return vehicle(list[0], true);
    step("Which vehicle?", '<div class="choices">' + list.map(function (v) { return choiceHtml({ id: v.id, label: v.name, sub: v.detail || "" }, 'data-id="' + v.id + '"'); }).join("") + "</div>", home);
    onChoices("[data-id]", function (b) { vehicle(list.find(function (x) { return x.id === Number(b.dataset.id); })); });
  }

  async function vehicle(v, only) {
    var full = await getJson("/vehicles/api/vehicles/" + v.id);
    var svc = C.serviceChoices(full && full.services);
    var html = '<div class="choices"><button type="button" class="choice big" id="cover"><b>Make it ' + esc(v.name) + "'s picture</b><span>" +
      (files.length > 1 ? "Uses the first photo; " : "") + (full && full.cover ? "replaces the one there now" : "shown on its card") + "</span></button></div>";
    html += svc.length ? '<div class="group">Or add to a service record</div><div class="choices">' + svc.map(function (c) { return choiceHtml(c, 'data-sid="' + c.id + '"'); }).join("") + "</div>"
      : '<p class="muted">No service records yet; add one in Vehicles to keep receipts there.</p>';
    step(v.name, html, only ? home : vehicles);
    $("cover").onclick = function () { send("cover", v.id, null, v.name + "'s picture", 1); };
    onChoices("[data-sid]", function (b) {
      var s = svc.find(function (x) { return x.id === Number(b.dataset.sid); });
      send("service", s.id, v.id, s.label + " (" + v.name + ")", files.length);
    });
  }

  // ---- the upload itself
  async function send(kind, id, extra, where, fit) {
    var d = C.DEST[kind];
    if (!fit) { say("There's no room for more photos there."); return; }
    var go = files.slice(0, fit);
    step("", "");
    say("Uploading…");
    var r = await familyPhotos.upload(go, {
      url: function (f) { return d.upload(id, f.name || "photo.jpg"); },
      onProgress: function (done, n) { say("Uploading " + done + " of " + n + "…"); },
    });
    var skipped = files.length - go.length;
    say(skipped ? skipped + (skipped === 1 ? " photo didn't fit." : " photos didn't fit.") : "");
    if (r.sent) finishShare();
    step("", '<p class="result" id="result">' + esc(C.doneText(r.sent, r.failed, where)) + '</p><div class="row">' +
      (r.sent ? '<a class="btn primary" id="openit" href="' + esc(d.open(id, extra)) + '">Open it</a>' : "") +
      '<button type="button" class="btn" id="again">' + (r.sent ? "Add them somewhere else too" : "Try again") + "</button></div>");
    $("again").onclick = home;
  }

  async function start() {
    var got = await Promise.all([getJson("/trips/api/state"), getJson("/house/api/tasks"), getJson("/vehicles/api/vehicles")]);
    lists.trips = got[0] && Array.isArray(got[0].trips) ? got[0] : null;
    lists.tasks = Array.isArray(got[1]) ? got[1] : null;
    lists.vehicles = Array.isArray(got[2]) && got[2].length ? got[2] : null;
    try { files = await fromApp(); } catch (e) { files = []; }
    drawThumbs();
    drawPicker();
    if (!files.length && !token) say("Pick the photos to add, or share them from your phone's gallery to the Family HQ app.");
    home();
  }

  window.addEventListener("DOMContentLoaded", start);
})();
