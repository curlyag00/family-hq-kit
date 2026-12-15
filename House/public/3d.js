// 3d.js - the house in 3D (2026-12-14): the floor plan with the rooms that have scans, a room's scan in the splat viewer (Spark, three.js),
// the year slider, pins, the 20 cm scale card and the two-tap measure. The viewer (3 MB) loads only when a room is opened.
/* global ScanRules, familyUI */
const R = ScanRules;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const toast = (t) => (window.familyUI && familyUI.toast ? familyUI.toast(t) : alert(t));

async function api(method, url, body, raw) {
  const r = await fetch(url, { method, headers: raw ? { "Content-Type": "application/octet-stream" } : body ? { "Content-Type": "application/json" } : {}, body: raw || (body ? JSON.stringify(body) : undefined) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `${r.status}`);
  return j;
}

let state = null;          // GET api/scans
let current = null;        // GET api/scans/:id
let view = null;           // the open viewer

// ---------------------------------------------------------------- the floor plan
async function loadPlan() {
  state = await api("GET", "api/scans");
  const w = state.scan_week;
  $("#week").innerHTML = w.active
    ? `<strong>It's scan week.</strong> Scan every room with Scaniverse and add it here. <a href="scan-help.html">How to scan a room</a>`
    : `Next scan week: Christmas week, Dec 25 to 31 (${w.days_until} day${w.days_until === 1 ? "" : "s"}). <a href="scan-help.html">How to scan a room</a>`;
  if (state.can_edit) $("#week").insertAdjacentHTML("beforeend", ` <button class="btn" id="remind">Remind me in To-do</button>`);
  const remind = $("#remind");
  if (remind) remind.onclick = addReminder;

  const floors = state.floors.map((f) => {
    if (!f.rooms.length) return `<div class="card"><h2>${esc(f.label)}</h2><p class="muted">No rooms drawn on Smart Home's floor plan yet.</p></div>`;
    const rooms = f.rooms.map((r) => {
      const last = r.years[r.years.length - 1];
      return `<g class="room${last ? " scanned" : ""}" ${last ? `data-scan="${last.scan_id}" tabindex="0" role="button" aria-label="${esc(r.name)}, scanned ${last.year}"` : ""}>
        <rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx=".3"/>
        <text x="${r.x + r.w / 2}" y="${r.y + r.h / 2 - (last ? 0.4 : 0)}">${esc(r.name)}</text>
        ${last ? `<text class="yr" x="${r.x + r.w / 2}" y="${r.y + r.h / 2 + 0.7}">${last.year}</text>` : ""}</g>`;
    }).join("");
    const off = f.unplaced.length ? `<p class="muted">Not drawn on the plan: ${f.unplaced.map(esc).join(", ")}</p>` : "";
    return `<div class="card"><h2>${esc(f.label)}</h2><svg viewBox="-0.5 -0.5 ${f.w + 1} ${f.h + 1}" role="img" aria-label="${esc(f.label)} floor plan">${rooms}</svg>${off}</div>`;
  }).join("");
  const offPlan = state.off_plan.length ? `<div class="card"><h2>Scanned, not on the plan</h2><ul class="list">${state.off_plan.map((r) =>
    `<li><a href="#" data-scan="${r.years[r.years.length - 1].scan_id}">${esc(r.name)}</a> <span class="muted">${r.years.map((y) => y.year).join(", ")}</span></li>`).join("")}</ul></div>` : "";
  const none = !state.drawn ? `<div class="card"><p>Smart Home's floor plan has no rooms yet (or Smart Home can't be reached). Draw the rooms there and they show up here.</p></div>` : "";
  $("#plan").innerHTML = none + floors + offPlan;
  for (const el of document.querySelectorAll("#plan [data-scan]")) {
    const open = (e) => { e.preventDefault(); openScan(Number(el.dataset.scan)); };
    el.addEventListener("click", open);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") open(e); });
  }
  renderAdd();
  loadVideos().catch(() => { $("#videos").hidden = true; });
}

function renderAdd() {
  const box = $("#add");
  box.hidden = !state.can_edit;
  if (!state.can_edit) return;
  const rooms = state.plan_rooms.length ? state.plan_rooms : [];
  box.innerHTML = `<h2>Add a scan</h2>
    <p class="muted">Export the room from Scaniverse as <strong>.spz</strong> (or .ply), up to ${state.max_mb} MB.</p>
    <form class="form" id="up">
      <label>Room ${rooms.length ? `<select name="room" required><option value="">Pick a room</option>${rooms.map((r) => `<option>${esc(r)}</option>`).join("")}</select>` : `<input name="room" required maxlength="30">`}</label>
      <label>Year <input name="year" type="number" min="2020" max="${new Date().getFullYear()}" value="${state.default_year}" required></label>
      <label>File <input name="file" type="file" accept=".spz,.ply" required></label>
      <div class="form-actions"><button class="btn" type="submit">Upload</button><progress id="up-prog" max="1" value="0" hidden></progress></div>
    </form>`;
  $("#up").onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const file = f.get("file");
    if (!file || !file.size) return toast("Pick the scan file.");
    if (file.size > state.max_mb * 1024 * 1024) return toast(`That file is over ${state.max_mb} MB. Export it as .spz from Scaniverse.`);
    const q = new URLSearchParams({ room: f.get("room"), year: f.get("year"), filename: file.name });
    const xhr = new XMLHttpRequest();
    const prog = $("#up-prog");
    prog.hidden = false;
    xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) prog.value = ev.loaded / ev.total; };
    xhr.onload = () => {
      prog.hidden = true;
      let j = {}; try { j = JSON.parse(xhr.responseText); } catch { /* shown below */ }
      if (xhr.status !== 201) return toast(j.error || `Upload failed (${xhr.status}).`);
      toast(`${j.room} ${j.year} added.`);
      loadPlan().then(() => openScan(j.id));
    };
    xhr.onerror = () => { prog.hidden = true; toast("The upload was cut off. Try again on Wi-Fi."); };
    xhr.open("POST", `api/scans?${q}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.send(file);
  };
}

// The scan week reminder: a yearly To-do for whoever taps it, on Dec 25 (To-do's own API, through the hub, as the signed-in person).
async function addReminder() {
  try {
    const w = state.scan_week;
    await api("POST", "../todo/api/tasks", { title: "Scan week: scan every room for House in 3D", due_date: w.from, repeat: { type: "yearly", month: 12, day: 25 },
      notes: "Scaniverse on the phone, the 20 cm scale card in each room, then add each scan in House > 3D. How to: House > 3D > How to scan." });
    toast("Added to your To-do for Dec 25, every year.");
  } catch (e) { toast(`To-do said: ${e.message}`); }
}

// ---------------------------------------------------------------- one room's scan
async function openScan(id) {
  current = await api("GET", `api/scans/${id}`);
  $("#plan").hidden = true; $("#add").hidden = true; $("#week").hidden = true; $("#videos").hidden = true; closeCompare(true);
  $("#room").hidden = false;
  $("#room-name").textContent = `${current.room}, ${current.year}`;
  const ys = current.years;
  const at = ys.findIndex((y) => y.scan_id === current.id);
  $("#years").innerHTML = ys.length > 1
    ? `<label>Year: <strong>${current.year}</strong><input type="range" min="0" max="${ys.length - 1}" step="1" value="${at}" list="ticks" aria-valuetext="${current.year}"></label>
       <datalist id="ticks">${ys.map((y, i) => `<option value="${i}" label="${y.year}"></option>`).join("")}</datalist>
       <div class="muted">${ys.map((y) => y.year).join(" · ")}</div>`
    : `<span class="muted">Scanned ${current.year}. Next year's scan week adds a year slider here.</span>`;
  const slider = $("#years input");
  if (slider) slider.onchange = () => openScan(ys[Number(slider.value)].scan_id);
  renderTools(); renderPins();
  await showSplat();
}

function closeScan() {
  if (view) view.dispose();
  view = null; current = null;
  $("#room").hidden = true; $("#plan").hidden = false; $("#week").hidden = false; $("#add").hidden = !(state && state.can_edit);
  $("#videos").hidden = !(vids && vids.can_edit);
}
$("#back").onclick = closeScan;

let mode = null, taps = [];
function setMode(m, msg) { mode = m; taps = []; say(msg || (current.scale_m ? "Drag to look around, pinch or scroll to move." : "Drag to look around. Place the scale card to measure.")); }
function say(t) { $("#msg").textContent = t; }

function renderTools() {
  const b = (id, label) => `<button class="btn" data-tool="${id}">${label}</button>`;
  $("#tools").innerHTML = b("measure", "Measure") + (current.can_edit ? b("scale", current.scale_m ? "Set scale again" : "Set scale (20 cm card)") + b("pin", "Add pin") + `<button class="btn" data-tool="delete">Delete this scan</button>` : "");
  for (const el of document.querySelectorAll("#tools [data-tool]")) el.onclick = () => tool(el.dataset.tool);
}

async function tool(t) {
  if (t === "measure") {
    if (!current.scale_m) return say(current.can_edit ? "Set the scale first: tap Set scale, then both ends of the 20 cm card." : "This scan has no scale yet.");
    return setMode("measure", "Tap the first point.");
  }
  if (t === "scale") return setMode("scale", "Tap one end of the 20 cm card.");
  if (t === "pin") return setMode("pin", "Tap where the pin goes.");
  if (t === "delete") {
    if (!confirm(`Delete the ${current.year} scan of ${current.room}?`)) return;
    await api("DELETE", `api/scans/${current.id}`);
    toast("Scan deleted."); closeScan(); loadPlan();
  }
}

async function onTap(p) {
  if (!mode) return;
  taps.push(p);
  if (mode === "measure") {
    if (taps.length < 2) return say("Tap the second point.");
    const m = R.measure(taps[0], taps[1], current.scale_m);
    setMode(null); say(`About ${m.text}. Tap Measure to measure again.`);
  } else if (mode === "scale") {
    if (taps.length < 2) return say("Now tap the other end of the card.");
    try { Object.assign(current, await api("PUT", `api/scans/${current.id}/scale`, { a: taps[0], b: taps[1] })); renderTools(); setMode(null, "Scale set. Tap Measure to measure anything in this room."); }
    catch (e) { setMode(null, e.message); }
  } else if (mode === "pin") {
    const pos = taps[0];
    setMode(null);
    await pinSheet(pos);
  }
}

async function pinSheet(pos) {
  const label = prompt("Pin name (what it is, e.g. Water shut-off):");
  if (!label) return;
  const kind = confirm("OK: open a thing in House.\nCancel: open a Binder entry.") ? "item" : "binder";
  const q = prompt(kind === "item" ? "Which thing? Type part of its name:" : "Which Binder entry? Type part of its title:");
  if (!q) return;
  try {
    let id = null;
    if (kind === "item") {
      const r = await api("GET", `api/search?q=${encodeURIComponent(q)}`);
      const hit = (r.results || []).find((x) => x.kind === "Thing");
      id = hit ? Number(String(hit.link).replace(/\D/g, "")) : null;
    } else {
      const r = await api("GET", `../binder/api/search?q=${encodeURIComponent(q)}`);
      const hit = (r.results || [])[0];
      id = hit ? Number(String(hit.link).replace(/\D/g, "")) : null;
    }
    if (!id) return toast("Nothing matched. Try other words.");
    await api("POST", `api/scans/${current.id}/pins`, { pos, label, link: { kind, id } });
    Object.assign(current, await api("GET", `api/scans/${current.id}`));
    renderPins();
  } catch (e) { toast(e.message); }
}

function renderPins() {
  $("#pins").innerHTML = current.pins.map((p) => `<li><a href="${esc(p.link)}">${esc(p.label)}</a>${p.gone ? ' <span class="muted">(that thing is gone)</span>' : ""}
    ${current.can_edit ? `<button class="icon-btn" data-unpin="${p.id}" aria-label="Remove pin ${esc(p.label)}">&times;</button>` : ""}</li>`).join("");
  for (const el of document.querySelectorAll("[data-unpin]")) el.onclick = async () => {
    await api("DELETE", `api/scan-pins/${el.dataset.unpin}`);
    Object.assign(current, await api("GET", `api/scans/${current.id}`)); renderPins();
  };
  if (view) view.setPins(current.pins);
}

// ---------------------------------------------------------------- step 2: walk-through videos, trained on the desktop overnight
let vids = null;           // GET api/scan-videos
const STATUS = { waiting: "waiting for tonight (1 to 6:30 AM)", training: "training on the desktop now", ready: "trained: compare it with the phone scan",
  failed: "training failed", picked: "the trained scan is in use", kept: "kept the phone scan" };

async function loadVideos() {
  vids = await api("GET", "api/scan-videos");
  const box = $("#videos");
  box.hidden = !vids.can_edit;
  if (!vids.can_edit) return;
  const rooms = state.plan_rooms;
  const list = vids.videos.length ? `<ul class="list vids">${vids.videos.map((v) => `<li><strong>${esc(v.room)}</strong> <span>${v.year}</span>
      <span class="muted">${esc(STATUS[v.status] || v.status)}${v.error ? `: ${esc(v.error)}` : ""}</span>
      ${v.trained_scan_id ? `<button class="btn" data-cmp="${v.id}">${v.phone_scan_id ? "Compare" : "Look"}</button>` : ""}
      <button class="btn ghost" data-del="${v.id}" aria-label="Remove the ${esc(v.room)} video">Remove</button></li>`).join("")}</ul>` : "";
  box.innerHTML = `<h2>Train a scan from a video</h2>
    <p class="muted">The desktop's graphics card turns a slow walk-through video into a 3D scan overnight. One room, or one continuous walk through
      the whole house. Up to ${vids.total_mb} MB (record at 1080p; a long one goes up in pieces). A trained scan only replaces the phone scan if Alex picks it.</p>
    <form class="form" id="vup">
      <label>Room <select name="room"><option value="">The whole house, one walk</option>${rooms.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
      <label>Year <input name="year" type="number" min="2020" max="${new Date().getFullYear()}" value="${state.default_year}" required></label>
      <label>Video <input name="file" type="file" accept="video/mp4,video/quicktime,.mp4,.mov" required></label>
      <div class="form-actions"><button class="btn" type="submit">Upload</button><progress id="vup-prog" max="1" value="0" hidden></progress></div>
    </form>${list}`;
  $("#vup").onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(e.target), file = f.get("file");
    if (!file || !file.size) return toast("Pick the video.");
    if (file.size > vids.total_mb * 1024 * 1024) return toast(`That video is over ${vids.total_mb} MB. Record at 1080p.`);
    // Over the per-request cap (Cloudflare's 100 MB), the video goes in pieces, in order; the server joins them.
    const piece = Math.max(1, vids.max_mb - 1) * 1024 * 1024;
    const parts = Math.max(1, Math.ceil(file.size / piece));
    const token = parts > 1 ? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("") : "";
    const prog = $("#vup-prog"), btn = e.target.querySelector("button[type=submit]");
    prog.hidden = false; prog.value = 0; btn.disabled = true;
    const done = (msg) => { prog.hidden = true; btn.disabled = false; if (msg) toast(msg); };
    const send = (i) => {
      const q = new URLSearchParams({ room: f.get("room"), year: f.get("year"), filename: file.name });
      if (token) { q.set("upload", token); q.set("part", i); q.set("parts", parts); }
      const xhr = new XMLHttpRequest();
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) prog.value = (i * piece + ev.loaded) / file.size; };
      xhr.onload = () => {
        let j = {}; try { j = JSON.parse(xhr.responseText); } catch { /* shown below */ }
        if (xhr.status === 202) return send(i + 1);
        if (xhr.status !== 201) return done(j.error || `Upload failed (${xhr.status}).`);
        done(`${j.room} video added. The desktop trains it tonight.`);
        loadVideos();
      };
      xhr.onerror = () => done("The upload was cut off. Try again on Wi-Fi.");
      xhr.open("POST", `api/scan-videos?${q}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.send(file.slice(i * piece, Math.min(file.size, (i + 1) * piece)));
    };
    send(0);
  };
  for (const b of box.querySelectorAll("[data-cmp]")) b.onclick = () => openCompare(vids.videos.find((v) => v.id === Number(b.dataset.cmp)));
  for (const b of box.querySelectorAll("[data-del]")) b.onclick = async () => {
    if (!confirm("Remove this video? A training that hasn't started is cancelled.")) return;
    try { await api("DELETE", `api/scan-videos/${b.dataset.del}`); loadVideos(); } catch (e) { toast(e.message); }
  };
}

// Side by side: the phone scan and the trained one, each in its own viewer; Alex picks which one the year slider shows.
let cmpViews = [];
async function openCompare(v) {
  $("#plan").hidden = true; $("#add").hidden = true; $("#week").hidden = true; $("#videos").hidden = true;
  $("#compare").hidden = false;
  $("#cmp-name").textContent = `${v.room}, ${v.year}`;
  const tools = $("#cmp-tools");
  tools.innerHTML = vids.can_pick
    ? `<button class="btn" id="use-trained">Use the trained scan</button>${v.phone_scan_id ? `<button class="btn ghost" id="use-phone">Keep the phone scan</button>` : ""}`
    : `<span class="muted">Alex picks which one stays.</span>`;
  const pick = (use) => async () => {
    try { await api("POST", `api/scan-videos/${v.id}/pick`, { use }); toast(use === "trained" ? "The trained scan is in use." : "Kept the phone scan."); closeCompare(); await loadPlan(); }
    catch (e) { toast(e.message); }
  };
  if ($("#use-trained")) $("#use-trained").onclick = pick("trained");
  if ($("#use-phone")) $("#use-phone").onclick = pick("phone");
  $("#cmp-a").parentElement.hidden = !v.phone_scan_id;
  const [a, b] = await Promise.all([v.phone_scan_id ? api("GET", `api/scans/${v.phone_scan_id}`) : null, api("GET", `api/scans/${v.trained_scan_id}`)]);
  for (const x of cmpViews) x.dispose();
  cmpViews = [];
  if (a) cmpViews.push(await miniViewer($("#cmp-a"), a));
  cmpViews.push(await miniViewer($("#cmp-b"), b));
}
function closeCompare(quiet) {
  for (const x of cmpViews) x.dispose();
  cmpViews = [];
  $("#compare").hidden = true;
  if (!quiet) { $("#plan").hidden = false; $("#week").hidden = false; $("#add").hidden = !(state && state.can_edit); $("#videos").hidden = !(vids && vids.can_edit); }
}
$("#cmp-back").onclick = () => closeCompare();

async function miniViewer(box, scan) {
  box.innerHTML = `<div class="msg">Loading…</div>`;
  const msg = box.querySelector(".msg");
  let THREE, S;
  try { THREE = await import("three"); S = await import("./vendor/spark.module.min.js"); } catch (e) { msg.textContent = `The 3D viewer couldn't load (${e.message}).`; return { dispose() {} }; }
  const canvas = document.createElement("canvas");
  box.prepend(canvas);
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false }); } catch { msg.textContent = "This browser can't show 3D (no WebGL)."; return { dispose() {} }; }
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(65, 1, 0.01, 500);
  scene.add(new S.SparkRenderer({ renderer }));
  const mesh = new S.SplatMesh({ url: scan.file, fileName: `scan.${scan.format}`, onProgress: (e) => e.lengthComputable && (msg.textContent = `Loading… ${Math.round((100 * e.loaded) / e.total)}%`) });
  mesh.quaternion.set(1, 0, 0, 0);   // both are y-down: see showSplat
  scene.add(mesh);
  const controls = new S.SparkControls({ canvas });
  const size = () => { const r = box.getBoundingClientRect(); renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.setSize(r.width, r.height, false); camera.aspect = r.width / r.height; camera.updateProjectionMatrix(); };
  size(); window.addEventListener("resize", size);
  renderer.setAnimationLoop(() => { controls.update(camera); renderer.render(scene, camera); });
  mesh.initialized.then(() => { msg.textContent = `${(scan.bytes / 1048576).toFixed(0)} MB`; }).catch((e) => { msg.textContent = `It couldn't be read (${e.message}).`; });
  return { dispose: () => { renderer.setAnimationLoop(null); window.removeEventListener("resize", size); mesh.dispose && mesh.dispose(); renderer.dispose(); canvas.remove(); } };
}

// ---------------------------------------------------------------- the splat viewer
async function showSplat() {
  if (view) view.dispose();
  view = null;
  say("Loading the scan…");
  let THREE, S;
  try {
    THREE = await import("three");
    S = await import("./vendor/spark.module.min.js");
  } catch (e) { return say(`The 3D viewer couldn't load (${e.message}).`); }
  const box = $("#viewer");
  const canvas = document.createElement("canvas");
  box.prepend(canvas);
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false }); } catch { canvas.remove(); return say("This browser can't show 3D (no WebGL)."); }
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 1, 0.01, 500);
  scene.add(new S.SparkRenderer({ renderer }));
  const mesh = new S.SplatMesh({ url: current.file, fileName: `scan.${current.format}`, onProgress: (e) => e.lengthComputable && say(`Loading the scan… ${Math.round((100 * e.loaded) / e.total)}%`) });
  mesh.quaternion.set(1, 0, 0, 0);   // y-down (Scaniverse, and COLMAP after the desktop's gravity alignment); this turns it upright
  scene.add(mesh);
  const controls = new S.SparkControls({ canvas });
  const size = () => { const r = box.getBoundingClientRect(); renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.setSize(r.width, r.height, false); camera.aspect = r.width / r.height; camera.updateProjectionMatrix(); };
  size(); window.addEventListener("resize", size);
  let pins = [], labels = [];
  const setPins = (list) => {
    for (const l of labels) l.remove();
    pins = list; labels = list.map((p) => { const a = document.createElement("a"); a.className = "pin"; a.href = p.link; a.textContent = p.label; box.appendChild(a); return a; });
  };
  setPins(current.pins);
  const v = new THREE.Vector3();
  renderer.setAnimationLoop(() => {
    controls.update(camera);
    renderer.render(scene, camera);
    const r = canvas.getBoundingClientRect();
    pins.forEach((p, i) => {
      v.set(p.pos[0], p.pos[1], p.pos[2]); mesh.localToWorld(v); v.project(camera);
      const show = v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
      labels[i].style.display = show ? "" : "none";
      if (show) { labels[i].style.left = `${((v.x + 1) / 2) * r.width}px`; labels[i].style.top = `${((1 - v.y) / 2) * r.height}px`; }
    });
  });
  mesh.initialized.then(() => setMode(null)).catch((e) => say(`The scan couldn't be read (${e.message}).`));
  // A tap (not a drag) in a tool mode: the point on the scan under the finger, in the scan's own coordinates (stored that way).
  const ray = new THREE.Raycaster();
  let down = null;
  canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener("pointerup", (e) => {
    if (!mode || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 8) return;
    const r = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObject(mesh, false)[0];
    if (!hit) return say("That missed the scan: tap right on a surface.");
    const local = mesh.worldToLocal(hit.point.clone());
    onTap([local.x, local.y, local.z].map((n) => Math.round(n * 1e4) / 1e4));
  });
  view = { setPins, dispose: () => { renderer.setAnimationLoop(null); window.removeEventListener("resize", size); for (const l of labels) l.remove(); mesh.dispose && mesh.dispose(); renderer.dispose(); canvas.remove(); } };
}

loadPlan().catch((e) => { $("#plan").innerHTML = `<div class="card state-error">Couldn't load the scans (${esc(e.message)}).</div>`; });
