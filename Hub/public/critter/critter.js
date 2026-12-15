// critter.js - "What I grew into this year" (house critter, 2026-12-13): draws /_hub/critter/year?y= as twelve month cards and the
// year's result. CritterYear.page(data) is plain so test/critter.test.js can run it; the data never holds a person.
(function (root) {
  "use strict";
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var WORDS = { crumb: ["crumb", "crumbs"], sprint: ["lap", "laps"], smug: ["win", "wins"], fat: ["big dinner", "big dinners"], pink: ["warm soak", "warm soaks"] };
  var SIZE = ["", "tiny", "small", "medium", "big", "very big"];
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  function ate(a) {
    var out = [];
    for (var k in WORDS) if (a && a[k]) out.push(a[k] + " " + WORDS[k][a[k] === 1 ? 0 : 1]);
    return out.length ? out.join(", ") : "Nothing this month";
  }
  var TRAIT_OF = { crumb: "round", sprint: "speedy", smug: "proud", fat: "chubby", pink: "rosy" };
  function page(d, svg) {
    var draw = svg || (root.HomeCore && root.HomeCore.critterSvg) || function () { return ""; };
    var html = "";
    for (var i = 0; i < d.months.length; i++) {
      var m = d.months[i];
      var mood = m.top === "fat" ? "fat" : m.top === "smug" ? "smug" : m.top === "pink" ? "pink" : m.points ? "fed" : "hungry";
      html += '<section class="cy-card"><span class="cy-pic">' + draw({ mood: mood, stage: m.stage, trait: m.top ? TRAIT_OF[m.top] : null }) + "</span>" +
        "<div><b>" + esc(MONTHS[i]) + "</b><span>" + esc(ate(m.ate)) + "</span></div></section>";
    }
    var end = d.points ? "I grew into a " + SIZE[d.stage] + (d.trait ? " " + d.trait : "") + " critter" : "I stayed small this year";
    html += '<section class="cy-card cy-end"><span class="cy-pic">' + draw({ mood: "fed", stage: d.stage, trait: d.trait }) + "</span>" +
      "<b>" + esc(end) + "</b><span>" + esc(ate(d.totals)) + " in " + esc(String(d.year)) + ". Thank you for feeding me.</span></section>";
    return html;
  }
  var api = { page: page, ate: ate };
  if (typeof module === "object" && module.exports) { module.exports = api; return; }
  root.CritterYear = api;
  var y = new URLSearchParams(location.search).get("y");
  fetch("/_hub/critter/year" + (y ? "?y=" + encodeURIComponent(y) : ""), { credentials: "same-origin", cache: "no-store" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      var body = document.getElementById("body");
      if (!d) { body.innerHTML = '<div class="cy-card"><span>Nothing to show.</span></div>'; return; }
      document.getElementById("head").textContent = "What I grew into in " + d.year;
      body.innerHTML = page(d);
    })
    .catch(function () { document.getElementById("body").innerHTML = '<div class="cy-card"><span>Could not load. Try again soon.</span></div>'; });
})(this);
