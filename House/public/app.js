/* House - vanilla JS PWA. Hash routes: #today #upkeep #things #inventory #projects #decisions(/id) #pets #experiments (adults, from Projects) */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $('#view');
const sheet = $('#sheet');

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => n == null ? '' : Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Number(n) % 1 ? 2 : 0 });
const fmtDate = (iso) => {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const opts = { month: 'short', day: 'numeric' };
  if (y !== new Date().getFullYear()) opts.year = 'numeric';
  return dt.toLocaleDateString('en-US', opts);
};
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());

// ------------------------------------------------------------------ api

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(url, opts);
  let data = null;
  try { data = await r.json(); } catch { /* empty */ }
  if (!r.ok) {
    const msg = (data && data.error) || `${r.status} ${r.statusText}`;
    if (method !== 'GET') toast(msg); // a failed load is shown in the view (familyUI.error), not twice
    throw new Error(msg);
  }
  return data;
}
const get = (u) => api('GET', u);

async function upload(ownerType, ownerId, file) {
  const r = await fetch(`api/files?owner_type=${ownerType}&owner_id=${ownerId}&filename=${encodeURIComponent(file.name)}`, {
    method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file,
  });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    toast(d.error || 'Upload failed');
    throw new Error('upload');
  }
}

const toast = (msg, undo) => familyUI.toast(msg, undo ? { undo } : {}); // the shared toast (_shared/ui.js)
// HS2-8: a deleted thing, project or decision (and its files) can be brought back from the toast, and for 30 days from "Recently deleted" on the Things tab.
const deletedToast = (msg, r) => toast(msg, r && r.trash ? async () => { await api('POST', `api/trash/${r.trash}/restore`); toast('Brought back'); render(); } : undefined);
// HS2-10: every thing as a bar from its purchase year to its expected replacement year, with the warranty end (green tick) and today (line). Years only; things with no purchase year are listed below.
async function lifecycleSheet() {
  const [items, fc] = await Promise.all([get('api/items'), get('api/replacements')]);
  const m = HouseLifecycle.rows(items, fc.things, todayIso());
  const bar = (r) => { const l = HouseLifecycle.layout(m, r); return `<li class="lc-row"><div class="lc-name">${esc(r.name)} <span class="muted">${r.start}${r.end != null ? ` to ${r.end}${r.estimated ? ' (usual life)' : ''}` : ''}${r.overdue ? ' · past its expected life' : ''}</span></div>
    <div class="lc-track" aria-hidden="true"><span class="lc-now" style="left:${l.now.toFixed(1)}%"></span><span class="lc-bar${r.overdue ? ' over' : ''}${r.end == null ? ' open' : ''}" style="left:${l.left.toFixed(1)}%;width:${l.width.toFixed(1)}%"></span>${l.warranty != null ? `<span class="lc-war" style="left:${l.warranty.toFixed(1)}%" title="warranty ends ${r.warranty}"></span>` : ''}</div></li>`; };
  openSheet('Lifecycle timeline', m.rows.length ? `<p class="muted" style="font-size:12.5px;margin-top:0">${m.from} to ${m.to}. The line is today; the green tick is where the warranty ends.</p><ul class="list lc">${m.rows.map(bar).join('')}</ul>${m.missing.length ? `<p class="muted" style="font-size:12.5px">No purchase year yet, so not drawn: ${m.missing.map(esc).join(', ')}.</p>` : ''}`
    : `<p class="muted">Nothing to draw yet: add a <b>Purchased</b> date to a thing (Edit) and it appears here.${m.missing.length ? ` ${m.missing.length} things have none.` : ''}</p>`);
}
async function trashSheet() {
  const rows = await get('api/trash');
  const KIND = { items: 'Thing', projects: 'Project', decisions: 'Decision', tasks: 'Upkeep task', project_todos: 'Project to-do', decision_criteria: 'Decision criterion', decision_options: 'Decision option', pets: 'Pet', pet_reminders: 'Pet reminder', rooms: 'Room' };
  openSheet('Recently deleted', rows.length ? `<ul class="list">${rows.map((r) => `<li><div class="row"><span class="main"><span class="title">${esc(r.label || '#' + r.row_id)}</span>
    <span class="sub">${esc(KIND[r.table_name] || r.table_name)} · deleted ${esc(String(r.deleted_at).slice(0, 10))}${r.deleted_by ? ' by ' + esc(r.deleted_by) : ''}</span></span>
    <button class="btn small" data-untrash="${r.id}">Restore</button></div></li>`).join('')}</ul><p class="muted" style="font-size:12.5px">Kept for 30 days, with their files.</p>` : '<p class="muted">Nothing deleted in the last 30 days.</p>');
  $$('[data-untrash]', $('#sheet-body')).forEach((b) => (b.onclick = async () => {
    try { await api('POST', `api/trash/${b.dataset.untrash}/restore`); toast('Brought back'); closeSheet(); render(); } catch (e) { toast(e.message, { tone: 'bad' }); }
  }));
}

// ------------------------------------------------------------------ shared bits

const STATUS_LABEL = { overdue: 'Overdue', soon: 'Due soon', unstarted: 'Not started', ok: 'On track', snoozed: 'Snoozed', waiting: 'Waiting for its season' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const TONE = { overdue: 'bad', soon: 'warn', ok: 'good' };
function duePill(t) {
  if (!t.active) return '<span class="tag">Paused</span>';
  if (t.status === 'unstarted') return '<span class="tag">Not started</span>';
  if (t.status === 'snoozed') return `<span class="tag">Snoozed to ${fmtDate(t.snooze_until)}</span>`;
  if (t.status === 'waiting') return `<span class="tag">Waiting for ${MONTHS[t.season_from - 1]}</span>`;
  const d = t.days_left;
  const txt = d < 0 ? `${-d}d late` : d === 0 ? 'Today' : d <= 14 ? `In ${d}d` : fmtDate(t.next_due);
  return `<span class="tag ${TONE[t.status] || ''}">${txt}</span>`;
}

// HS2-5: "Tick several" on the Upkeep tab. A due or overdue task gets a check box; "Log N done today" logs them all (the same call as Done) with one Undo.
let sweep = false;
const sweepSel = new Set();
const sweepable = (t) => t.active && (t.status === 'overdue' || t.status === 'soon');

// The dryer breathing test (2026-12-12): where the vent task's baseline stands (src/dryer.js). Nothing at all before Smart Home answers.
function breathingLine(d) {
  if (!d || d.state === 'no data') return '';
  const m = (x) => `${Math.round(x)} min`;
  const text = d.state === 'learning'
    ? (d.baseline == null ? `Breathing test: learning the dryer's normal (${d.baseline_loads} of 5 loads since ${fmtDate(d.baseline_from)}).`
      : `Breathing test: normal is ${m(d.baseline)} past LG's estimate; waiting for 5 newer loads (${d.current_loads} so far).`)
    : `Breathing test: loads run ${m(d.current)} past LG's estimate, against ${m(d.baseline)} after the last cleaning.`;
  return `<p class="muted">${esc(text)}</p>`;
}

function taskRow(t, { quick = false, pick = false } = {}) {
  const sub = [t.breathing ? 'The dryer is taking longer: check the vent' : null, t.every, t.season ? `season ${t.season}` : null, t.assignee ? `for ${t.assignee}` : null, t.item_name, t.last_done ? `last ${fmtDate(t.last_done)}` : null].filter(Boolean).join(' · ');
  return `<li><div class="row">
    <button class="row" data-task="${t.id}">
      <span class="main"><span class="title">${esc(t.title)}</span><br><span class="sub">${esc(sub)}</span></span>
    </button>
    <span class="end">${t.status === 'unstarted' ? '' : duePill(t)}${pick ? `<label class="pick" aria-label="Tick ${esc(t.title)}"><input type="checkbox" data-pick="${t.id}" ${sweepSel.has(t.id) ? 'checked' : ''}></label>` : quick ? `<button class="btn small primary" data-done="${t.id}">${t.status === 'unstarted' ? 'Log' : 'Done'}</button>` : ''}</span>
  </div></li>`;
}

// Quick "done today" with undo.
async function quickDone(id) {
  const r = await api('POST', `api/tasks/${id}/done`, {});
  toast('Logged for today', async () => { await api('DELETE', `api/completions/${r.id}`); render(); });
  render();
}

// ------------------------------------------------------------------ forms

/* fields: [{ name, label, type?, options?, list?, wide?, required?, placeholder? }]; list = a key of LISTS (datalist suggestions) */
const LISTS = { rooms: [], plan: { drawn: false, rooms: [], not_placed: [] } };
function formHtml(fields, values = {}) {
  return `<div class="form">${fields.map((f) => {
    const v = values[f.name] ?? f.default ?? '';
    const req = f.required ? 'required' : '';
    const cls = f.wide || f.type === 'textarea' ? 'wide' : '';
    let input;
    if (f.type === 'textarea') input = `<textarea name="${f.name}" ${req} placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>`;
    else if (f.type === 'select') input = `<select name="${f.name}" ${req}>${f.options.map((o) => {
      const [val, lab] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`;
    }).join('')}</select>`;
    else if (f.type === 'every') input = `<span class="inline">
        <input name="every_n" type="number" min="1" step="1" required value="${esc(values.every_n ?? 1)}" style="max-width:90px">
        <select name="every_unit">${['day', 'week', 'month', 'year'].map((u) => `<option value="${u}" ${u === (values.every_unit || 'month') ? 'selected' : ''}>${u}s</option>`).join('')}</select>
      </span>`;
    else if (f.list) input = `<input name="${f.name}" list="dl-${f.name}" ${req} value="${esc(v)}" autocomplete="off"><datalist id="dl-${f.name}">${(LISTS[f.list] || []).map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`;
    else input = `<input name="${f.name}" type="${f.type || 'text'}" ${f.type === 'number' ? 'step="any"' : ''} ${req} value="${esc(v)}" placeholder="${esc(f.placeholder || '')}">`;
    return `<label class="${cls}">${esc(f.label)}${input}</label>`;
  }).join('')}</div>`;
}

function readForm(root) {
  const out = {};
  for (const el of $$('input[name], select[name], textarea[name]', root)) out[el.name] = el.value;
  return out;
}

/*
 * Open a form in the sheet. onSave(values) resolves when saved; onDelete is
 * optional and shown on the left.
 */
function openForm(title, fields, values, onSave, onDelete) {
  openSheet(title, `<form id="f">${formHtml(fields, values)}
    <div class="form-actions">
      ${onDelete ? '<button type="button" class="btn danger" id="f-del">Delete</button>' : ''}
      <span class="right"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></span>
    </div></form>`);
  const f = $('#f');
  f.onsubmit = async (e) => {
    e.preventDefault();
    const btn = f.querySelector('.primary'); btn.disabled = true;
    try { await onSave(readForm(f)); } catch { btn.disabled = false; return; }
  };
  if (onDelete) $('#f-del').onclick = async (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed) { await onDelete(); return; }
    b.dataset.armed = '1'; b.textContent = 'Tap again to delete';
  };
  setTimeout(() => f.querySelector('input,select,textarea')?.focus(), 50);
}

// ------------------------------------------------------------------ sheet

let sheetBack = null;
function openSheet(title, html, back = null) {
  $('#sheet-title').textContent = title;
  $('#sheet-body').innerHTML = html;
  sheetBack = back;
  if (!sheet.open) sheet.showModal();
  $('#sheet-body').scrollTop = 0;
}
function closeSheet() { if (sheet.open) sheet.close(); }
sheet.addEventListener('click', (e) => {
  // X and backdrop always close; Cancel goes back to the sheet it came from.
  if (e.target.closest('[data-dismiss]')) return closeSheet();
  if (e.target === sheet || e.target.closest('[data-close]')) {
    if (e.target.closest('[data-close]') && sheetBack) { const b = sheetBack; sheetBack = null; b(); return; }
    closeSheet();
  }
});
sheet.addEventListener('close', () => { sheetBack = null; render(); });

function filesHtml(files, ownerType, ownerId) {
  return `<div class="files">${files.map((f) => `<span class="file">
      <a href="api/files/${f.id}" target="_blank" rel="noopener" title="${esc(f.filename)}">📎 ${esc(f.filename)}</a>
      ${ownerType === 'item' && /^image\/(jpeg|png|webp)$/.test(f.mime || '') ? `<button type="button" class="btn small" data-readphoto="${f.id}" title="Read the brand, model and serial off this photo">Read label</button>` : ''}
      <button type="button" data-delfile="${f.id}" aria-label="Remove ${esc(f.filename)}">&times;</button></span>`).join('')}
    <label class="btn small" style="display:inline-flex;align-items:center">+ Add file
      <input type="file" multiple hidden data-upload="${ownerType}:${ownerId}" accept="image/*,application/pdf"></label>
  </div>`;
}

// HS2-4: "Read label" on a photo of a thing. The runner reads brand / model / serial off it; the answer waits here as a suggestion and Fill in blanks only fills empty fields.
function wireReads(root, itemId, reopen) {
  const box = $('#reads-box', root);
  if (!box) return;
  let timer = null;
  const paint = async () => {
    clearTimeout(timer);
    if (!document.body.contains(box)) return;
    let reads = [];
    try { reads = await get(`api/items/${itemId}/reads`); } catch { return; }
    box.innerHTML = reads.map((r) => {
      if (r.state === 'requested' || r.state === 'running') return `<div class="card note"><b>Reading the photo…</b> <span class="muted">this takes up to a minute</span></div>`;
      if (r.state === 'failed') return `<div class="card note">Could not read that photo: ${esc(r.error || 'unknown')} <button type="button" class="btn small" data-readdismiss="${r.id}">OK</button></div>`;
      const found = [r.brand && `Brand: ${esc(r.brand)}`, r.model && `Model: ${esc(r.model)}`, r.serial && `Serial: ${esc(r.serial)}`, r.made_on && `Made: ${esc(r.made_on)}`].filter(Boolean).join(' · ');
      const will = Object.keys(r.will_set || {});
      return `<div class="card note"><b>Read from the photo</b><br>${found}${r.note ? `<br><span class="muted">${esc(r.note)}</span>` : ''}<br>
        ${will.length ? `<button type="button" class="btn small primary" data-readapply="${r.id}">Fill in blanks (${will.join(', ')})</button>` : '<span class="muted">Everything it read is already filled in.</span>'}
        <button type="button" class="btn small" data-readdismiss="${r.id}">Dismiss</button></div>`;
    }).join('');
    for (const b of $$('[data-readapply]', box)) b.onclick = async () => { try { await api('POST', `api/reads/${b.dataset.readapply}/apply`, {}); toast('Filled in'); reopen(); } catch (e) { toast(e.message, { tone: 'bad' }); } };
    for (const b of $$('[data-readdismiss]', box)) b.onclick = async () => { try { await api('POST', `api/reads/${b.dataset.readdismiss}/dismiss`, {}); } catch { /* already gone */ } paint(); };
    if (reads.some((r) => r.state === 'requested' || r.state === 'running')) timer = setTimeout(paint, 3000);
  };
  for (const b of $$('[data-readphoto]', root)) b.onclick = async () => {
    try { await api('POST', `api/items/${itemId}/read-photo`, { file_id: Number(b.dataset.readphoto) }); paint(); } catch (e) { toast(e.message, { tone: 'bad' }); }
  };
  paint();
}

function wireFiles(root, reopen) {
  for (const inp of $$('[data-upload]', root)) inp.onchange = async () => {
    const [type, id] = inp.dataset.upload.split(':');
    try {
      for (const file of inp.files) await upload(type, id, await shrink(file));   // HS2-11: phone photos are shrunk to ~300 KB here too, like Quick add
      toast(inp.files.length > 1 ? `${inp.files.length} files added` : 'File added');
    } catch { /* upload() already said why (CR-18: a wrong kind of file is refused) */ }
    reopen();
  };
  for (const b of $$('[data-delfile]', root)) b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'delete?'; return; }
    await api('DELETE', `api/files/${b.dataset.delfile}`);
    reopen();
  };
}

// ------------------------------------------------------------------ tasks

let itemsCache = [];
async function itemOptions() {
  itemsCache = await get('api/items');
  return [['', '— none —'], ...itemsCache.filter((i) => !i.retired_on).map((i) => [i.id, i.name])];
}

async function taskSheet(id) {
  const [tasks, history] = await Promise.all([get('api/tasks'), get(`api/tasks/${id}/history`)]);
  const t = tasks.find((x) => x.id === Number(id));
  if (!t) return closeSheet();
  const reopen = () => taskSheet(id);
  openSheet(t.title, `
    <p>${duePill(t)} <span class="muted">${esc(t.every)}${t.next_due ? ` · next ${fmtDate(t.next_due)}` : ''}</span></p>
    <dl class="kv">
      ${t.item_name ? `<dt>For</dt><dd><a href="#things" data-item="${t.item_id}">${esc(t.item_name)}</a></dd>` : ''}
      ${t.season ? `<dt>Season</dt><dd>${esc(t.season)} (only due then)</dd>` : ''}
      ${t.assignee ? `<dt>Assigned to</dt><dd>${esc(t.assignee)}</dd>` : ''}
      ${t.outdoor ? '<dt>Outdoor</dt><dd>Yes (weather suggestions mention it)</dd>' : ''}
      <dt>Last done</dt><dd>${t.last_done ? fmtDate(t.last_done) : 'Never logged'}</dd>
      <dt>Times done</dt><dd>${t.times_done}</dd>
    </dl>
    ${t.breathing ? `<div class="note"><b>${esc(t.breathing)}</b></div>` : ''}${breathingLine(t.dryer_test)}
    ${t.how_to ? `<div class="note">${esc(t.how_to)}</div>` : ''}
    <div class="actions" style="margin-top:16px">
      <button class="btn primary" id="t-done">${t.status === 'unstarted' ? 'Log when it was last done' : 'Mark done…'}</button>
      ${t.status === 'overdue' || t.status === 'soon' ? '<button class="btn" id="t-snooze">Snooze a week</button><button class="btn" id="t-skip">Skip this time</button>' : ''}
      <button class="btn" id="t-edit">Edit</button>
      <a class="btn" href="${todoHref(t.title)}">+ To-do</a>
      <a class="btn" href="${familyUI.calUrl({ title: t.title, date: t.next_due })}" target="_blank" rel="noopener">+ Calendar</a>
    </div>
    <h3 class="sub-head">History</h3>
    ${history.length ? `<table class="table">${history.map((c) => `<tr>
        <td>${fmtDate(c.done_on)}${c.kind && c.kind !== 'done' ? ` <span class="tag">${c.kind === 'skipped' ? 'skipped' : 'estimated'}</span>` : ''}${c.done_by ? ` <span class="muted">· ${esc(c.done_by)}</span>` : ''}${c.notes ? `<br><span class="muted">${esc(c.notes)}</span>` : ''}${(c.photos || []).length ? `<div class="done-thumbs">${c.photos.map((p) => `<a href="api/completion-photos/${p.id}" target="_blank" rel="noopener"><img src="api/completion-photos/${p.id}" alt="${esc(p.filename)}" loading="lazy"></a>`).join('')}</div>` : ''}</td>
        <td class="r money">${c.cost != null ? money(c.cost) : ''}</td>
        <td class="r"><button class="btn small" data-delc="${c.id}">Remove</button></td></tr>`).join('')}</table>`
      : '<p class="muted">Nothing logged yet.</p>'}
  `);
  $('#t-done').onclick = () => doneForm(t, reopen);
  $('#t-edit').onclick = () => taskForm(t, reopen);
  const sk = $('#t-skip');
  if (sk) sk.onclick = async () => {
    try {
      const r = await api('POST', `api/tasks/${t.id}/skip`, {});
      toast('Skipped this time: the clock starts over today', { undo: async () => { await api('DELETE', `api/completions/${r.id}`); render(); } });
      closeSheet(); render();
    } catch (e) { toast(e.message || 'Could not skip', { tone: 'bad' }); }
  };
  const sn = $('#t-snooze');
  if (sn) sn.onclick = async () => {
    const d = new Date(); d.setDate(d.getDate() + 7);
    await api('PUT', `api/tasks/${t.id}`, { snooze_until: new Intl.DateTimeFormat('en-CA').format(d) });
    toast('Snoozed for a week'); reopen();
  };
  for (const b of $$('[data-delc]')) b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Sure?'; return; }
    await api('DELETE', `api/completions/${b.dataset.delc}`); reopen();
  };
  const link = $('[data-item]', $('#sheet-body'));
  if (link) link.onclick = (e) => { e.preventDefault(); itemSheet(link.dataset.item); };
}

// Opens the To-do app's add sheet with this text filled in (hub: /todo/ next to /house/).
function todoHref(text) { return `../todo/#add=${encodeURIComponent(text)}`; }

function doneForm(t, back) {
  openForm(`Done: ${t.title}`, [
    { name: 'done_on', label: 'Date', type: 'date', required: true, default: todayIso() },
    { name: 'cost', label: 'Cost (optional)', type: 'number', placeholder: '0.00' },
    { name: 'notes', label: 'Notes', type: 'textarea', placeholder: 'Filter size, who did it, what you found…' },
  ], {}, async (v) => {
    const r = await api('POST', `api/tasks/${t.id}/done`, v);
    // BB-2: photos picked below go up once the entry exists (shrunk to 2000 px on the phone first)
    const up = pending.length ? await familyPhotos.upload(pending, { url: (f) => `api/completion-photos?completion_id=${r.id}&filename=${encodeURIComponent(f.name || 'photo.jpg')}` }) : null;
    toast(up && up.sent ? `Logged with ${up.sent} photo${up.sent === 1 ? '' : 's'}` : 'Logged'); back();
  });
  sheetBack = back;
  // BB-2 Photos everywhere: the shared picker (camera or library), up to 10 per entry
  const pending = [];
  const box = document.createElement('div');
  box.className = 'done-photos';
  box.innerHTML = '<label>Photos (optional)</label><span class="muted small-note" id="done-photo-note" role="status"></span>';
  box.insertBefore(familyPhotos.picker({ onFiles: (files) => {
    pending.push(...files.slice(0, 10 - pending.length));
    $('#done-photo-note').textContent = `${pending.length} photo${pending.length === 1 ? '' : 's'} ready: they upload when you Save.`;
  } }), box.lastChild);
  $('#f').insertBefore(box, $('#f .form-actions'));
}

// t with an id edits that task; t without one is a template for a new task
// (the item sheet passes { item_id } so the new task is linked to it).
async function taskForm(t, back) {
  const editing = Boolean(t && t.id);
  const opts = await itemOptions();
  const people = ((await whoAmI()).people || []);
  const monthOpts = [['', 'Year-round'], ...MONTHS.map((m, i) => [i + 1, m])];
  const fields = [
    { name: 'title', label: 'Task', required: true, wide: true },
    { name: 'every', label: 'Repeat every', type: 'every' },
    { name: 'season_from', label: 'Only in season: from', type: 'select', options: monthOpts },
    { name: 'season_to', label: '… through', type: 'select', options: monthOpts },
    { name: 'assignee', label: 'Whose job', type: 'select', options: [['', 'Anyone'], ...people.map((n) => [n, n])] },
    { name: 'outdoor', label: 'Outdoor job', type: 'select', options: [['0', 'No'], ['1', 'Yes (weather tips)']] },
    { name: 'item_id', label: 'For', type: 'select', options: opts },
    { name: 'how_to', label: 'How to / notes', type: 'textarea' },
  ];
  if (editing) fields.splice(7, 0, { name: 'active', label: 'Status', type: 'select', options: [['1', 'Active'], ['0', 'Paused']] });
  openForm(editing ? 'Edit task' : 'New task', fields, t || {}, async (v) => {
    if (editing) { await api('PUT', `api/tasks/${t.id}`, v); back(); }
    else {
      const r = await api('POST', 'api/tasks', v);
      if (back) back(); else taskSheet(r.id);
    }
    toast('Saved');
  }, editing ? async () => { await api('DELETE', `api/tasks/${t.id}`); closeSheet(); toast('Task deleted'); } : null);
  if (back) sheetBack = back;
}

// ------------------------------------------------------------------ items

const CATEGORIES = ['Appliance', 'HVAC', 'Plumbing', 'Electrical', 'Safety', 'Exterior', 'Smart home', 'Furniture', 'Electronics', 'Kitchenware',
  'Decor', 'Tools', 'Sports & outdoor', 'Clothing', 'Jewelry', 'Books & media', 'Toys', 'Other'];
/*
 * The thing form (redesigned 2026-11-18). Grouped in sections instead of 16 fields in one column: what it is, how to identify it, the purchase,
 * warranty and life, manual and notes, then status (In use / Retired) with Delete set apart. Money fields take "$2,629.50", model and serial
 * are monospace capitals with no autocorrect, warranty has "+1 / 2 / 5 / 10 years from purchase" shortcuts, and Save stays on screen.
 * A new thing shows the first three sections and folds the rest under "More details".
 */
const MONEY_FIELDS = ['price', 'replacement_cost'];
const moneyText = (n) => n == null || n === '' ? '' : Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyValue = (s) => String(s ?? '').replace(/[$,\s]/g, '');
function addYears(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y + n, m - 1, d));
  if (t.getUTCMonth() !== m - 1) t.setUTCDate(0);   // Feb 29 + 1 year -> Feb 28
  return t.toISOString().slice(0, 10);
}

function itemFormHtml(i) {
  const isNew = !i.id;
  const v = (k) => esc(i[k] ?? '');
  const usual = i.life && i.life.life_source === 'usual' ? i.life.life_years : null;
  const vendors = [...new Set(itemsCache.map((x) => x.vendor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const retired = !!i.retired_on;
  const field = (label, input, { wide = false, hint = '' } = {}) =>
    `<label class="${wide ? 'wide' : ''}">${label}${input}${hint ? `<span class="hint">${hint}</span>` : ''}</label>`;
  const money = (name) => `<span class="affix"><span aria-hidden="true">$</span><input name="${name}" inputmode="decimal" autocomplete="off" value="${esc(moneyText(i[name]))}" placeholder="0.00" data-money></span>`;
  const sec = (title, body) => `<fieldset class="fsec"><legend>${title}</legend><div class="form">${body}</div></fieldset>`;

  const basics = sec('What it is',
    field('Name', `<input name="name" required value="${v('name')}" placeholder="e.g. Refrigerator">`, { wide: true }) +
    field('Category', `<select name="category">${CATEGORIES.map((c) => `<option ${c === (i.category || 'Appliance') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`) +
    field('Room', roomPicker(i.room), LISTS.plan.drawn ? { hint: 'Rooms from the floor plan in Smart Home' } : {}));
  const ident = sec('Identify it',
    field('Brand', `<input name="brand" value="${v('brand')}" autocomplete="off">`, { wide: true }) +
    field('Model number', `<input name="model" class="mono" value="${v('model')}" autocapitalize="characters" autocomplete="off" spellcheck="false">`) +
    field('Serial number', `<input name="serial" class="mono" value="${v('serial')}" autocapitalize="characters" autocomplete="off" spellcheck="false">`) +
    (isNew ? '' : `<p class="hint wide">Both are on the nameplate sticker. Add a photo of it on this thing's page and tap <b>Read label</b> to fill them in.</p>`));
  const bought = sec('Purchase',
    field('Purchased on', `<input name="purchased_on" type="date" value="${v('purchased_on')}">`) +
    field('Price paid', money('price')) +
    field('Bought from', `<input name="vendor" list="dl-vendor" autocomplete="off" value="${v('vendor')}" placeholder="Store or website"><datalist id="dl-vendor">${vendors.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`, { wide: true }));
  const cover = sec('Warranty and life',
    field('Warranty ends', `<input name="warranty_until" type="date" value="${v('warranty_until')}">
      <span class="chips quick" role="group" aria-label="Set the warranty from the purchase date">${[1, 2, 5, 10].map((n) => `<button type="button" class="chip" data-wy="${n}">${n} yr</button>`).join('')}</span>`,
      { wide: true, hint: '<span data-wy-hint>Shortcuts count from the purchase date.</span>' }) +
    field('Expected to last', `<span class="affix end"><input name="life_years" inputmode="numeric" value="${v('life_years')}" placeholder="${usual ? `Usual: ${usual}` : 'Usual'}"><span aria-hidden="true">years</span></span>`,
      { hint: 'Leave blank for the usual.' }) +
    field('Cost to replace today', money('replacement_cost'), { hint: 'Each, for insurance and the fund.' }) +
    field('How many', `<input name="qty" inputmode="numeric" value="${esc(i.qty ?? 1)}">`));
  const notes = sec('Manual and notes',
    field('Manual or support page', `<input name="manual_url" type="url" inputmode="url" value="${v('manual_url')}" placeholder="https://">`, { wide: true }) +
    field('Notes', `<textarea name="notes" rows="3" placeholder="Filter size, quirks, who installed it">${v('notes')}</textarea>`, { wide: true }));
  const status = isNew ? '' : `<fieldset class="fsec"><legend>Status</legend>
      <div class="seg" role="radiogroup" aria-label="Status">
        <button type="button" role="radio" class="chip" data-status="use" aria-checked="${!retired}" aria-pressed="${!retired}">In use</button>
        <button type="button" role="radio" class="chip" data-status="retired" aria-checked="${retired}" aria-pressed="${retired}">Retired or replaced</button>
      </div>
      <label class="retired-on" ${retired ? '' : 'hidden'}>Retired on<input name="retired_on" type="date" value="${v('retired_on')}"></label>
      <p class="hint">Retiring keeps its receipts, repairs and history and moves it to the Retired list.</p>
      <div class="danger-zone"><button type="button" class="btn small danger" id="f-del">Delete this thing</button>
        <span class="hint">Removes it and its files. You can bring it back from Recently deleted for 30 days.</span></div>
    </fieldset>`;
  return `<form id="f" class="tform" novalidate>${basics}${ident}${bought}
    ${isNew ? `<details class="more"><summary>More details <span class="muted">warranty, life, manual, notes</span></summary>${cover}${notes}</details>` : cover + notes}
    ${status}
    <div class="form-actions sticky"><span class="right"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${isNew ? 'Add thing' : 'Save changes'}</button></span></div>
  </form>`;
}

function openItemForm(title, i, onSave, onDelete) {
  openSheet(title, itemFormHtml(i));
  const f = $('#f');
  const purchased = $('[name=purchased_on]', f);
  const warranty = $('[name=warranty_until]', f);
  // warranty shortcuts follow the purchase date
  const syncChips = () => {
    const ok = !!purchased.value;
    for (const b of $$('[data-wy]', f)) {
      b.disabled = !ok;
      b.setAttribute('aria-pressed', String(ok && warranty.value === addYears(purchased.value, Number(b.dataset.wy))));
    }
    const h = $('[data-wy-hint]', f); if (h) h.textContent = ok ? 'Shortcuts count from the purchase date.' : 'Add the purchase date to use the shortcuts.';
  };
  for (const b of $$('[data-wy]', f)) b.onclick = () => { warranty.value = addYears(purchased.value, Number(b.dataset.wy)); syncChips(); };
  purchased.addEventListener('input', syncChips); warranty.addEventListener('input', syncChips); syncChips();
  // money: tidy on blur
  for (const m of $$('[data-money]', f)) m.addEventListener('blur', () => { const n = moneyValue(m.value); if (n !== '' && Number.isFinite(Number(n))) m.value = moneyText(n); });
  // notes grow with their text
  const ta = $('textarea', f); const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.max(84, ta.scrollHeight + 2)}px`; }; ta.addEventListener('input', grow); grow();
  // status switch
  const retiredOn = $('[name=retired_on]', f);
  for (const b of $$('[data-status]', f)) b.onclick = () => {
    const ret = b.dataset.status === 'retired';
    for (const x of $$('[data-status]', f)) { const on = x === b; x.setAttribute('aria-checked', String(on)); x.setAttribute('aria-pressed', String(on)); }
    $('.retired-on', f).hidden = !ret;
    retiredOn.value = ret ? (retiredOn.value || todayIso()) : '';
  };
  if (onDelete) $('#f-del').onclick = async (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed) { await onDelete(); return; }
    b.dataset.armed = '1'; b.textContent = 'Tap again to delete';
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const out = readForm(f);
    for (const k of MONEY_FIELDS) out[k] = moneyValue(out[k]);
    for (const k of ['model', 'serial']) out[k] = out[k].trim().toUpperCase();
    const bad = (k, label) => out[k] !== '' && !Number.isFinite(Number(out[k])) && label;
    const err = !out.name.trim() ? 'Give it a name' : bad('price', 'Price paid needs to be a number') || bad('replacement_cost', 'Cost to replace needs to be a number')
      || bad('life_years', 'Expected to last needs a number of years') || bad('qty', 'How many needs a number');
    if (err) { toast(err); return; }
    const btn = f.querySelector('.primary'); btn.disabled = true;
    try { await onSave(out); } catch { btn.disabled = false; }
  };
  if (!i.id) setTimeout(() => $('[name=name]', f).focus(), 50);
}

function warrantyText(i) {
  if (!i.warranty_until) return null;
  const days = Math.round((Date.parse(i.warranty_until) - Date.parse(todayIso())) / 864e5);
  return days < 0 ? `warranty ended ${fmtDate(i.warranty_until)}` : `warranty to ${fmtDate(i.warranty_until)}`;
}

// HS2-2: one-off repairs and service visits on a thing. HS2-3: its expected life.
const EVENT_FIELDS = [
  { name: 'kind', label: 'What', type: 'select', options: [['repair', 'Repair'], ['service', 'Service visit'], ['part', 'Part replaced'], ['other', 'Other']] },
  { name: 'happened_on', label: 'When', type: 'date' },
  { name: 'cost', label: 'Cost', type: 'number' },
  { name: 'vendor', label: 'Who did it' },
  { name: 'notes', label: 'Notes', type: 'textarea', placeholder: 'What was wrong, what was done, part numbers' },
];
const EVENT_NAMES = { repair: 'Repair', service: 'Service visit', part: 'Part replaced', other: 'Other' };
function lifeText(l) {
  if (!l || !l.life_years) return '';
  const base = `${l.life_years} years` + (l.life_source === 'usual' ? ' (usual for its kind)' : '');
  if (l.replace_year == null) return base + ', add the purchase date to see when';
  return base + (l.years_left < 0 ? `, past it since ${l.replace_year}` : l.years_left === 0 ? ', due this year' : `, about ${l.replace_year}`);
}
function eventsHtml(i) {
  const list = i.events.map((e) => `<li><div class="row"><span class="main"><span class="title">${esc(EVENT_NAMES[e.kind] || e.kind)}${e.cost != null ? ` · ${money(e.cost)}` : ''}</span><br>
    <span class="sub">${esc([fmtDate(e.happened_on), e.vendor, e.notes].filter(Boolean).join(' · '))}</span></span>
    <span class="end"><button class="btn small" data-event-del="${e.id}">Remove</button></span></div></li>`).join('');
  const replace = i.replacement_cost != null ? i.replacement_cost : i.price;
  const vs = i.repairs_total > 0 && replace ? ` against ${money(replace)} to replace it${i.repairs_total >= replace / 2 ? ': over half, worth weighing a replacement' : ''}` : '';
  return `<h3 class="sub-head">Repairs and service</h3>
    ${i.repairs_total > 0 ? `<p class="muted" style="font-size:14px">Repairs so far: <b>${money(i.repairs_total)}</b>${esc(vs)}.</p>` : ''}
    ${list ? `<div class="card flush"><ul class="list">${list}</ul></div>` : '<p class="muted">Nothing logged. Log a repair or a service visit when one happens.</p>'}
    <div class="actions" style="margin-top:8px"><button class="btn" id="i-event">+ Repair or service</button></div>`;
}

// HS2-3: what is expected to need replacing in the next 10 years, and a yearly amount to set aside. Says what is missing when it can't tell.
function forecastHtml(fc) {
  if (!fc || !fc.things.length) return '';
  const due = fc.years.filter((y) => y.items.length);
  const link = (x) => `<a href="#things/${x.id}">${esc(x.name)}</a>`;
  const missing = [
    fc.missing.purchase_date.length && `${fc.missing.purchase_date.length} without a purchase date (${fc.missing.purchase_date.slice(0, 4).map(link).join(', ')}${fc.missing.purchase_date.length > 4 ? '…' : ''})`,
    fc.missing.cost.length && `${fc.missing.cost.length} without a cost to replace`,
  ].filter(Boolean);
  return `<section class="section"><div class="section-head"><h2>Replacements ahead</h2>${fc.fund_per_year ? `<span class="meta">set aside about ${money(fc.fund_per_year)} a year</span>` : ''}</div>
    ${due.length ? `<div class="card flush"><ul class="list">${due.map((y) => `<li><div class="row"><span class="main"><span class="title">${y.year}${y.total ? ` · ${money(y.total)}` : ''}</span><br>
      <span class="sub">${y.items.map((x) => link(x) + (x.overdue ? ' (past its usual life)' : '')).join(', ')}</span></span></div></li>`).join('')}</ul></div>` : '<p class="muted" style="font-size:13px;margin:0 2px 8px">Nothing is expected to need replacing in the next 10 years, as far as the dates go.</p>'}
    ${missing.length ? `<p class="muted" style="font-size:13px;margin:6px 2px 0">To forecast every thing: ${missing.join('; ')}. Expected life uses the usual figure for its kind unless a thing's Edit says otherwise.</p>` : ''}
  </section>`;
}

let partsCache = [];
const KIND_LABEL = { filter: 'Filter', bulb: 'Bulb', battery: 'Battery', consumable: 'Supply' };
const partLine = (p) => `${esc(KIND_LABEL[p.kind] || p.kind)}: <b>${esc(p.name)}</b>${p.spec ? ` <span class="mono">${esc(p.spec)}</span>` : ''}${p.note ? ` <span class="muted">(${esc(p.note)})</span>` : ''}`;
const partFindRow = (f) => `<li><div class="row"><span class="main"><span class="title">${esc(f.item_name)}</span><br>
  <span class="sub">${f.parts.map(partLine).join('<br>')}${f.source_url ? `<br><a href="${esc(f.source_url)}" target="_blank" rel="noopener">where it was read</a>` : ''}</span></span>
  <span class="end"><button class="btn small primary" data-pfind-apply="${f.id}">Add</button> <button class="btn small" data-pfind-dismiss="${f.id}">Dismiss</button></span></div></li>`;
function storeRows(parts) {
  return parts.map((p) => `<li><button class="row" data-item="${p.item_id}"><span class="main"><span class="title">${partLine(p)}</span><br>
    <span class="sub">${esc([p.item_name, p.room].filter(Boolean).join(' · '))}</span></span></button></li>`).join('');
}
function partsHtml(i) {
  if (!i.parts || !i.parts.length) return '';
  return `<h3 class="sub-head">Parts to buy (filters, bulbs, batteries)</h3><div class="card flush"><ul class="list">${i.parts.map((p) => `<li><div class="row"><span class="main"><span class="title">${partLine(p)}</span></span>
    <span class="end"><button class="btn small" data-part-del="${p.id}">Remove</button></span></div></li>`).join('')}</ul></div>`;
}

async function itemSheet(id) {
  const i = await get(`api/items/${id}`);
  const reopen = () => itemSheet(id);
  const rows = [
    ['Category', i.category], ['Room', i.room], ['Brand', i.brand], ['Model #', i.model], ['Serial #', i.serial],
    ['Purchased', i.purchased_on && fmtDate(i.purchased_on)], ['Price paid', i.price != null && money(i.price)], ['From', i.vendor],
    ['Replace for', i.replacement_cost != null && `${money(i.replacement_cost)}${i.qty > 1 ? ' each' : ''}`], ['Quantity', i.qty > 1 && String(i.qty)],
    ['Warranty', warrantyText(i)], ['Expected life', !i.retired_on && lifeText(i.life)], ['Retired', i.retired_on && fmtDate(i.retired_on)],
  ].filter(([, v]) => v);
  openSheet(i.name, `
    <dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}
      ${i.manual_url ? `<dt>Manual</dt><dd><a href="${esc(i.manual_url)}" target="_blank" rel="noopener">${esc(i.manual_url.replace(/^https?:\/\//, '').slice(0, 48))}</a></dd>` : ''}
    </dl>
    ${i.notes ? `<div class="note">${esc(i.notes)}</div>` : ''}
    ${!i.model || !i.serial ? '<p class="muted" style="font-size:14px">Tip: photograph the nameplate sticker and add it below, then copy the model and serial into Edit.</p>' : ''}
    <div class="actions" style="margin-top:14px"><button class="btn" id="i-edit">Edit</button><button class="btn" id="i-task">+ Upkeep task</button><a class="btn" href="${todoHref(i.name)}">+ To-do</a><a class="btn" href="${familyUI.calUrl({ title: i.name, date: null })}" target="_blank" rel="noopener">+ Calendar</a></div>
    ${photosHtml(i.files)}
    <h3 class="sub-head">Receipts, manuals, photos</h3>
    ${filesHtml(i.files, 'item', i.id)}
    <div id="reads-box" aria-live="polite"></div>
    ${i.recalls.length ? `<h3 class="sub-head">Recalls</h3><div class="card flush"><ul class="list">${i.recalls.map((m) => recallRow(m, { item: false })).join('')}</ul></div>` : ''}
    ${i.checklist ? `<h3 class="sub-head">Test every feature</h3>
      <p class="muted small-note">${esc(STEP_SOURCE[i.checklist.source] || '')}. Used by its warranty walk.</p>
      <ol class="walk-steps">${i.checklist.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
      <div class="actions"><button class="btn small" id="i-steps">Edit steps</button></div>` : ''}
    ${partsHtml(i)}
    ${eventsHtml(i)}
    <h3 class="sub-head">Upkeep</h3>
    ${i.tasks.length ? `<div class="card flush"><ul class="list">${i.tasks.map((t) => taskRow(t)).join('')}</ul></div>` : '<p class="muted">No tasks for this.</p>'}
  `);
  wireFiles($('#sheet-body'), reopen);
  wireReads($('#sheet-body'), i.id, reopen);
  wireRecalls($('#sheet-body'), reopen);
  await loadRooms();
  $('#i-edit').onclick = () => openItemForm(`Edit ${i.name}`, i, async (v) => {
    await api('PUT', `api/items/${i.id}`, v); toast('Saved'); reopen();
  }, async () => { const r = await api('DELETE', `api/items/${i.id}`); closeSheet(); deletedToast('Deleted', r); });
  $('#i-task').onclick = () => taskForm({ item_id: i.id, every_n: 1, every_unit: 'year' }, reopen);
  // Saving marks the list as the family's own: the night look-up never replaces it. An empty list goes back to the starter.
  if ($('#i-steps')) $('#i-steps').onclick = () => openForm(`Steps for ${i.name}`, [{ name: 'checklist', label: 'One step per line', type: 'textarea', placeholder: 'Run the self-clean cycle' }],
    { checklist: i.checklist.source === 'starter' ? '' : i.checklist.steps.join('\n') }, async (v) => { await api('PUT', `api/items/${i.id}/checklist`, v); toast('Saved'); reopen(); });
  $('#i-event').onclick = () => openForm(`Repair or service: ${i.name}`, EVENT_FIELDS, { kind: 'repair' }, async (v) => {
    await api('POST', `api/items/${i.id}/events`, v); toast('Logged'); reopen();
  });
  for (const b of $$('[data-event-del]', $('#sheet-body'))) b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again'; return; }
    await api('DELETE', `api/item-events/${b.dataset.eventDel}`); toast('Removed'); reopen();
  };
  for (const b of $$('[data-part-del]', $('#sheet-body'))) b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again'; return; }
    await api('DELETE', `api/parts/${b.dataset.partDel}`); toast('Removed'); reopen();
  };
  for (const b of $$('[data-task]', $('#sheet-body'))) b.onclick = () => taskSheet(b.dataset.task);
}

// ------------------------------------------------------------------ recalls (2026-10-27, roadmap F.1)
// The server keeps a copy of the CPSC recall list and suggests matches; someone says whether each is ours. Never pushed.

function recallRow(m, { item = true } = {}) {
  const facts = [m.recall_date && `recalled ${fmtDate(m.recall_date)}`, m.remedy && `remedy: ${m.remedy.replace(/\n/g, ', ')}`, m.hazard && `hazard: ${m.hazard.replace(/\n/g, ', ')}`].filter(Boolean).join(' · ');
  return `<li><div class="row"><span class="main">
      <span class="title">${item ? `${esc(m.item_name)}: ` : ''}${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.title)}</a>` : esc(m.title)}</span><br>
      <span class="sub">${m.state === 'mine' ? '<span class="tag bad">Applies to ours</span> ' : ''}${esc(m.state === 'pending' ? m.reason : facts)}${m.state === 'pending' && facts ? `<br>${esc(facts)}` : ''}</span>
      <span class="actions" style="display:flex;gap:8px;margin-top:8px">${m.state === 'pending'
      ? `<button class="btn small primary" data-recall="${m.id}" data-to="mine">It's ours</button><button class="btn small" data-recall="${m.id}" data-to="not-mine">Not ours</button>`
      : `<button class="btn small" data-recall="${m.id}" data-to="undo">Change</button>`}</span></span></div></li>`;
}

function wireRecalls(root, reopen) {
  for (const b of $$('[data-recall]', root)) b.onclick = async () => {
    const id = b.dataset.recall;
    await api('POST', `api/recall-matches/${id}/${b.dataset.to}`, {});
    if (b.dataset.to === 'undo') toast('Back to undecided');
    else toast(b.dataset.to === 'mine' ? 'Marked as ours: follow the remedy on the recall page' : 'Marked not ours', async () => { await api('POST', `api/recall-matches/${id}/undo`, {}); reopen(); });
    reopen();
  };
}

function recallStatus(s) {
  if (!s || !s.last_try) return 'The recall check runs for the first time tonight.';
  const when = s.last_ok ? `last checked ${fmtDate(s.last_ok.slice(0, 10))}` : 'not finished yet';
  return `Recall check: ${s.recalls.toLocaleString()} CPSC recalls, ${when}. ${s.checked} of ${s.items} things can be checked (they need a brand or a model number).${s.error ? ` Last try failed: ${s.error}` : ''}`;
}

// ------------------------------------------------------------------ inventory (2026-10-16, roadmap P.4)
// Room by room, the same items as Things, valued at the cost to replace today (else the price paid) x qty.
// Phone-first: one screen to snap photos and add an item. Photos are shrunk on the phone before upload.

const isPic = (f) => /^image\/(png|jpeg|gif|webp)$/.test(f.mime);
const photosHtml = (files) => {
  const pics = files.filter(isPic);
  return pics.length ? `<div class="thumbs">${pics.map((f) => `<a href="api/files/${f.id}" target="_blank" rel="noopener"><img src="api/files/${f.id}" alt="${esc(f.filename)}" loading="lazy"></a>`).join('')}</div>` : '';
};

async function loadRooms() {
  const [inv, plan] = await Promise.all([get('api/inventory'), get('api/plan-rooms').catch(() => null)]);
  LISTS.rooms = inv.rooms.filter((r) => r.id).map((r) => r.name);
  if (plan) LISTS.plan = plan;
  return inv;
}

// BB-8: once rooms are drawn on Smart Home's floor plan, the room is picked from them (grouped by floor). A room that matches none
// (blank, "Downstairs", an old name) stays exactly as typed until someone picks a plan room: it is offered as its own choice.
// No plan yet: the old free-text box with the inventory's rooms as suggestions.
const normRoom = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
function roomPicker(current) {
  const plan = LISTS.plan;
  if (!plan.drawn) return `<input name="room" list="dl-room" autocomplete="off" value="${esc(current || '')}" placeholder="Pick or type"><datalist id="dl-room">${LISTS.rooms.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`;
  const hit = plan.rooms.find((r) => normRoom(r.name) === normRoom(current));
  const keep = current && !hit ? `<option value="${esc(current)}" selected>${esc(current)} (not on the plan)</option>` : '';
  const floors = [...new Set(plan.rooms.map((r) => r.floor_label))];
  return `<select name="room"><option value="" ${!current ? 'selected' : ''}>Not placed</option>${keep}${floors.map((f) => `<optgroup label="${esc(f)}">${plan.rooms.filter((r) => r.floor_label === f)
    .map((r) => `<option value="${esc(r.name)}" ${hit && hit.name === r.name ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</optgroup>`).join('')}</select>`;
}

// Phone photos are 3-12 MB; a 1600 px JPEG keeps the detail an adjuster needs at ~300 KB.
async function shrink(file) {
  // HEIC / HEIF too (CR-18): the server takes JPEG / PNG / WebP / GIF / PDF only, so an iPhone photo is turned into a JPEG here where the browser can read it.
  const heic = /^image\/hei[cf]$/.test(file.type);
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    return blob && (heic || blob.size < file.size) ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

const QUICK_FIELDS = [
  { name: 'name', label: 'What is it?', required: true, wide: true, placeholder: 'e.g. 65" Sony TV' },
  { name: 'category', label: 'Category', type: 'select', options: CATEGORIES },
  { name: 'qty', label: 'Quantity', type: 'number', default: 1 },
  { name: 'replacement_cost', label: 'Cost to replace today (each)', type: 'number', placeholder: 'a rough number is fine' },
  { name: 'brand', label: 'Brand' },
];

function quickAdd(room, back) {
  openSheet(room ? `Add to ${room}` : 'Add an item', `<form id="qa">
    <label class="btn" style="width:100%;margin-bottom:12px">📷 Take or pick photos
      <input type="file" id="qa-pics" accept="image/*" capture="environment" multiple hidden></label>
    <div id="qa-prev" class="thumbs"></div>
    ${formHtml(QUICK_FIELDS, { category: 'Furniture' })}
    <p class="muted" style="font-size:13px">Model, serial, receipt and purchase date can be added later from the item.</p>
    <div class="form-actions"><span class="right"><button type="button" class="btn" data-close>Cancel</button>
      <button type="button" class="btn" id="qa-another">Save + add another</button><button class="btn primary">Save</button></span></div></form>`, back);
  let pics = [];
  $('#qa-pics').onchange = async (e) => {
    pics = pics.concat(await Promise.all([...e.target.files].map(shrink)));
    $('#qa-prev').innerHTML = pics.map((p) => `<img src="${URL.createObjectURL(p)}" alt="">`).join('');
  };
  const save = async (again) => {
    const f = $('#qa');
    if (!f.reportValidity()) return;
    for (const b of $$('button', f)) b.disabled = true;
    try {
      const r = await api('POST', 'api/items', { ...readForm(f), room: room || null });
      for (const p of pics) await upload('item', r.id, p);
      toast(`Added${pics.length ? ` with ${pics.length} photo${pics.length > 1 ? 's' : ''}` : ''}`);
      if (again) quickAdd(room, back); else roomSheet(room || 'Not in a room yet');
    } catch { for (const b of $$('button', f)) b.disabled = false; }
  };
  $('#qa').onsubmit = (e) => { e.preventDefault(); save(false); };
  $('#qa-another').onclick = () => save(true);
}

async function roomSheet(name) {
  const inv = await loadRooms();
  const r = inv.rooms.find((x) => x.name === name);
  if (!r) return closeSheet();
  const reopen = () => roomSheet(name);
  openSheet(r.name, `
    <div class="tiles" style="margin-bottom:12px"><div class="tile"><div class="v">${r.count}</div><div class="l">items</div></div>
      <div class="tile"><div class="v">${money(r.total) || '$0'}</div><div class="l">to replace</div></div>
      <div class="tile"><div class="v ${r.walked_on ? 'good' : ''}">${r.walked_on ? fmtDate(r.walked_on) : '—'}</div><div class="l">walked through</div></div></div>
    <div class="actions"><button class="btn primary" id="r-add">+ Add item</button>
      ${r.id ? `<button class="btn" id="r-walk">${r.walked_on ? 'Walked through again today' : 'Mark walked through'}</button><button class="btn" id="r-edit">Rename</button>` : ''}</div>
    ${r.items.length ? `<div class="card flush" style="margin-top:14px"><ul class="list">${r.items.map((i) => `<li><button class="row" data-inv-item="${i.id}">
      ${i.photo_ids[0] ? `<img class="inv-thumb" src="api/files/${i.photo_ids[0]}" alt="" loading="lazy">` : '<span class="inv-thumb none">📷</span>'}
      <span class="main"><span class="title">${esc(i.name)}${i.qty > 1 ? ` <span class="muted">× ${i.qty}</span>` : ''}</span><br>
      <span class="sub">${esc([i.category, i.brand].filter(Boolean).join(' · '))}</span></span>
      <span class="end">${i.valued ? money(i.value) : '<span class="tag warn">no value</span>'}</span></button></li>`).join('')}</ul></div>`
      : '<p class="muted" style="margin-top:14px">Nothing listed in this room yet.</p>'}
    ${r.id && !r.count ? '<p style="margin-top:14px"><button class="btn danger" id="r-del">Delete this room</button></p>' : ''}`);
  $('#r-add').onclick = () => quickAdd(r.id ? r.name : '', reopen);
  for (const b of $$('[data-inv-item]', $('#sheet-body'))) b.onclick = async () => { await itemSheet(b.dataset.invItem); sheetBack = reopen; };
  if (!r.id) return;
  $('#r-walk').onclick = async () => { await api('PUT', `api/rooms/${r.id}`, { walked_on: todayIso() }); toast('Marked walked through'); reopen(); };
  $('#r-edit').onclick = () => openForm(`Rename ${r.name}`, [{ name: 'name', label: 'Room name', required: true }], r, async (v) => {
    await api('PUT', `api/rooms/${r.id}`, v); toast('Renamed'); roomSheet(v.name.trim());
  }, null);
  const del = $('#r-del');
  if (del) del.onclick = async () => {
    if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = 'Tap again to delete'; return; }
    await api('DELETE', `api/rooms/${r.id}`); closeSheet(); toast('Room deleted');
  };
}

// ------------------------------------------------------------------ projects

// A project with its own app (Remodel) links to it; relative, so it stays inside the hub.
const projectLink = (p) => p.link ? `<li><a class="row" href="${esc(p.link)}"><span class="main"><span class="title" style="color:var(--accent)">Open Remodel →</span></span></a></li>` : '';

async function projectSheet(id) {
  const [p, decisions] = await Promise.all([get(`api/projects/${id}`), get('api/decisions')]);
  const linked = decisions.filter((d) => d.project_id === p.id);
  const reopen = () => projectSheet(id);
  const open = p.todos.filter((d) => !d.done_on);
  openSheet(p.name, `
    <p><span class="tag ${p.status === 'active' ? 'good' : ''}">${esc(p.status)}</span>
      <span class="muted">${[p.category, p.method === 'diy' ? 'DIY' : p.method === 'contractor' ? 'Contractor' : null,
        p.target_on ? `target ${fmtDate(p.target_on)}` : null].filter(Boolean).map((x) => ` · ${esc(x)}`).join('')}</span></p>
    <div class="card" style="padding:14px 16px;margin-bottom:12px">
      <div class="faint" style="font:700 11px var(--sans);text-transform:uppercase;letter-spacing:.1em">Estimated cost</div>
      <div class="money" style="font:800 32px var(--display);line-height:1.15;margin-top:2px">${p.cost_low != null || p.cost_high != null ? estText(p) : '<span class="muted">not set</span>'}</div>
      ${p.cost_low != null && p.cost_high != null && p.cost_low !== p.cost_high ? `<div class="muted" style="font-size:13px">midpoint ${money(p.cost_mid)}</div>` : ''}
    </div>
    ${p.notes ? `<div class="note">${esc(p.notes)}</div>` : ''}
    <div class="actions" style="margin-top:14px">
      <button class="btn" id="p-edit">Edit project</button>
    </div>

    <h3 class="sub-head">Decisions &amp; to-dos <span class="muted" style="text-transform:none;letter-spacing:0">(${open.length} open)</span></h3>
    <div>${p.todos.map((d) => `<label class="check ${d.done_on ? 'done' : ''}">
        <input type="checkbox" data-todo="${d.id}" ${d.done_on ? 'checked' : ''}>
        <span class="t">${esc(d.title)}${d.notes ? `<small>${esc(d.notes)}</small>` : ''}${d.due_on && !d.done_on ? `<small>due ${fmtDate(d.due_on)}</small>` : ''}</span>
        <button type="button" class="btn small" data-deltodo="${d.id}">&times;</button>
      </label>`).join('')}</div>
    <form id="todo-add" class="inline" style="display:flex;gap:8px;margin-top:8px">
      <input name="title" placeholder="Add a decision or to-do" required><button class="btn">Add</button>
    </form>

    ${linked.length ? `<h3 class="sub-head">Decision notebook</h3><div class="card flush"><ul class="list">${linked.map((d) => `<li><button class="row" data-decision="${d.id}">
      <span class="main"><span class="title">${esc(d.title)}</span><br><span class="sub">${esc(d.status === 'decided' && d.picked_name ? `picked ${d.picked_name}` : DECISION_STATUS[d.status])}</span></span></button></li>`).join('')}</ul></div>` : ''}

    <h3 class="sub-head">Quotes, plans, photos</h3>
    ${filesHtml(p.files, 'project', p.id)}
  `);
  for (const b of $$('[data-decision]', $('#sheet-body'))) b.onclick = async () => { await decisionSheet(b.dataset.decision); sheetBack = reopen; };
  wireFiles($('#sheet-body'), reopen);
  $('#p-edit').onclick = () => projectForm(p, reopen);
  for (const c of $$('[data-todo]')) c.onchange = async () => {
    await api('PUT', `api/todos/${c.dataset.todo}`, { done_on: c.checked ? todayIso() : null }); reopen();
  };
  for (const b of $$('[data-deltodo]')) b.onclick = async (e) => {
    e.preventDefault();
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'delete?'; return; }
    await api('DELETE', `api/todos/${b.dataset.deltodo}`); reopen();
  };
  $('#todo-add').onsubmit = async (e) => {
    e.preventDefault();
    await api('POST', 'api/todos', { project_id: p.id, title: e.target.title.value });
    reopen();
  };
}

// Backlog fields (migration 003): category, DIY vs contractor, low-high estimate.
// Cost is an ESTIMATE used to rank projects (no budget / paid / quoted tracking).
const PROJECT_CATEGORIES = ['Interior', 'Exterior', 'Systems', 'Safety', 'Outdoor'];
let projFilter = { status: 'all', method: 'all', sort: 'category' };
const midpoint = (p) => { const lo = p.cost_low ?? p.cost_high ?? 0; const hi = p.cost_high ?? lo; return (lo + hi) / 2; };
const short$ = (n) => (n >= 1000 ? `$${(n / 1000).toFixed(n % 1000 === 0 || n >= 100000 ? 0 : 1)}K` : `$${Math.round(n)}`);
function estText(p) {
  if (p.cost_low == null && p.cost_high == null) return '';
  const lo = p.cost_low ?? p.cost_high, hi = p.cost_high ?? lo;
  return lo === hi ? short$(lo) : `${short$(lo)}–${short$(hi)}`;
}

function projectForm(p, back) {
  openForm(p ? 'Edit project' : 'New project', [
    { name: 'name', label: 'Name', required: true, wide: true },
    { name: 'category', label: 'Category', type: 'select', options: [['', '—'], ...PROJECT_CATEGORIES.map((c) => [c, c])] },
    { name: 'method', label: 'Who does it', type: 'select', options: [['', '—'], ['diy', 'DIY'], ['contractor', 'Contractor']] },
    { name: 'cost_low', label: 'Estimate, low ($)', type: 'number' },
    { name: 'cost_high', label: 'Estimate, high ($)', type: 'number' },
    { name: 'status', label: 'Status', type: 'select', options: [['planning', 'Planned'], ['active', 'In progress'], ['done', 'Done'], ['shelved', 'Shelved']] },
    { name: 'started_on', label: 'Started', type: 'date' },
    { name: 'target_on', label: 'Target finish', type: 'date' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ], p || {}, async (v) => {
    if (p) { await api('PUT', `api/projects/${p.id}`, v); back(); }
    else { const r = await api('POST', 'api/projects', v); projectSheet(r.id); }
    toast('Saved');
  }, p ? async () => { const r = await api('DELETE', `api/projects/${p.id}`); closeSheet(); deletedToast('Project deleted', r); } : null);
  if (back) sheetBack = back;
}

// ------------------------------------------------------------------ decisions (2026-10-27, roadmap X.2)
// One page per purchase or project decision: must-haves pass or fail, nice-to-haves are scored 0-5 with a weight,
// every option has an installed price, and the pick is kept with why (and what would change our mind).

let me = null;
let taskWho = 'all';   // HS-4: the Upkeep tab's whose-tasks filter
const whoAmI = async () => (me ||= await get('api/me').catch(() => ({ user: null, deals: false })));

const DECISION_STATUS = { open: 'Open', decided: 'Decided', dropped: 'Dropped' };
const pct = (n) => (n == null ? '' : `${n}%`);

async function decisionForm(d, back) {
  const projects = await get('api/projects');
  openForm(d ? 'Edit decision' : 'New decision', [
    { name: 'title', label: 'What are we deciding?', required: true, wide: true, placeholder: 'e.g. New dishwasher' },
    { name: 'problem', label: 'What problem does it solve?', type: 'textarea' },
    { name: 'constraints', label: 'Limits (measurements, budget, must fit…)', type: 'textarea', placeholder: '24 in. wide opening, under $1,200 installed' },
    { name: 'project_id', label: 'Part of project', type: 'select', options: [['', '— none —'], ...projects.map((p) => [p.id, p.name])] },
    { name: 'tax_rate', label: 'Sales tax (%)', type: 'number', default: 8.25 },
    ...(d ? [{ name: 'status', label: 'Status', type: 'select', options: Object.entries(DECISION_STATUS) }] : []),
  ], d || {}, async (v) => {
    if (d) { await api('PUT', `api/decisions/${d.id}`, v); back(); }
    else { const r = await api('POST', 'api/decisions', v); location.hash = '#decisions'; decisionSheet(r.id); }
    toast('Saved');
  }, d ? async () => { const r = await api('DELETE', `api/decisions/${d.id}`); closeSheet(); deletedToast('Decision deleted', r); } : null);
  if (back) sheetBack = back;
}

function criterionForm(d, c, back) {
  openForm(c ? 'Edit what matters' : 'Add what matters', [
    { name: 'name', label: 'What matters', required: true, wide: true, placeholder: 'Quiet (under 44 dB), third rack, fits 24 in.' },
    { name: 'kind', label: 'Kind', type: 'select', options: [['must', 'Must have (yes / no)'], ['nice', 'Nice to have (scored 0-5)']] },
    { name: 'weight', label: 'How much it counts (nice to haves)', type: 'select', options: [['1', '1 · a little'], ['2', '2'], ['3', '3 · normal'], ['4', '4'], ['5', '5 · a lot']] },
  ], c || { kind: 'nice', weight: 3 }, async (v) => {
    if (c) await api('PUT', `api/decision-criteria/${c.id}`, v);
    else await api('POST', 'api/decision-criteria', { ...v, decision_id: d.id, sort: d.criteria.length });
    toast('Saved'); back();
  }, c ? async () => { await api('DELETE', `api/decision-criteria/${c.id}`); toast('Removed'); back(); } : null);
  sheetBack = back;
}

function optionForm(d, o, back) {
  openForm(o ? `Edit ${o.name}` : 'Add an option', [
    { name: 'name', label: 'Option', required: true, wide: true, placeholder: 'Bosch 800 SHP78CM5N' },
    { name: 'url', label: 'Link', type: 'url', wide: true },
    { name: 'price', label: 'Price ($)', type: 'number' },
    { name: 'accessories', label: 'Accessories / parts ($)', type: 'number' },
    { name: 'install', label: 'Installation / delivery ($, no tax)', type: 'number' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ], o || {}, async (v) => {
    if (o) await api('PUT', `api/decision-options/${o.id}`, v);
    else await api('POST', 'api/decision-options', { ...v, decision_id: d.id, sort: d.options.length });
    toast('Saved'); back();
  }, o ? async () => { await api('DELETE', `api/decision-options/${o.id}`); toast('Option removed'); back(); } : null);
  sheetBack = back;
}

function pickForm(d, o, back) {
  openForm(`Pick ${o.name}`, [
    { name: 'why', label: 'Why this one?', type: 'textarea', required: true },
    { name: 'change_mind', label: 'What would change our mind?', type: 'textarea', placeholder: 'It goes on sale under $900, or reviews show the pump failing' },
  ], { why: d.why, change_mind: d.change_mind }, async (v) => {
    await api('POST', `api/decisions/${d.id}/decide`, { option_id: o.id, why: v.why });
    await api('PUT', `api/decisions/${d.id}`, { change_mind: v.change_mind });
    toast(`Picked ${o.name}`); back();
  });
  sheetBack = back;
}

function watchForm(d, back) {
  const pickName = d.options.find((o) => o.id === d.picked_option_id)?.name;
  openForm('Deals watch', [
    { name: 'watch_query', label: 'Words to look for', wide: true, placeholder: pickName || '' },
    { name: 'watch_target', label: 'Buy at or under ($)', type: 'number' },
  ], { watch_query: d.watch_query || pickName || '', watch_target: d.watch_target }, async (v) => {
    await api('PUT', `api/decisions/${d.id}`, v); toast('Saved'); back();
  });
  sheetBack = back;
}

const optionPrice = (d, o) => {
  if (o.installed == null) return '<span class="muted">no price yet</span>';
  const parts = [o.price != null && `${money(o.price)} price`, o.accessories != null && `${money(o.accessories)} parts`,
    o.tax && `${money(Math.round(o.tax * 100) / 100)} tax (${d.tax_rate}%)`, o.install != null && `${money(o.install)} install`].filter(Boolean);
  return `<b class="money">${money(Math.round(o.installed))}</b> <span class="muted">installed</span><br><span class="sub">${parts.join(' + ')}</span>`;
};

const mustTag = (o) => o.must === 'pass' ? '<span class="tag good">Meets every must</span>'
  : o.must === 'fail' ? `<span class="tag bad">Fails: ${esc(o.failed.join(', '))}</span>`
  : `<span class="tag">${o.unknown.length} must${o.unknown.length === 1 ? '' : 's'} not checked</span>`;

function optionCard(d, o) {
  const musts = d.criteria.filter((c) => c.kind === 'must');
  const nices = d.criteria.filter((c) => c.kind === 'nice');
  const picked = d.picked_option_id === o.id;
  const chip = (c, n, label) => `<button type="button" class="chip" aria-pressed="${o.scores[c.id] === n}" data-score="${o.id}:${c.id}:${n}" aria-label="${esc(c.name)}: ${label}">${label}</button>`;
  return `<div class="card" style="padding:14px 16px;margin-bottom:12px${picked ? ';outline:2px solid var(--accent)' : ''}">
    <div style="display:flex;gap:10px;align-items:baseline;justify-content:space-between">
      <div><span class="tag">#${o.rank}</span> <b>${o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener">${esc(o.name)}</a>` : esc(o.name)}</b>${picked ? ' <span class="tag good">Picked</span>' : ''}</div>
      ${o.score != null ? `<div class="money" style="font:800 22px var(--display)" title="weighted nice-to-have score">${pct(o.score)}</div>` : ''}
    </div>
    <p style="margin:6px 0">${optionPrice(d, o)}</p>
    <p style="margin:6px 0">${musts.length ? mustTag(o) : ''}</p>
    ${musts.map((c) => `<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--line)">
      <span>${esc(c.name)} <span class="faint" style="font-size:12px">must</span></span><span class="chips">${chip(c, 1, 'Yes')}${chip(c, 0, 'No')}</span></div>`).join('')}
    ${nices.map((c) => `<div style="padding:6px 0;border-top:1px solid var(--line)">
      <div>${esc(c.name)} <span class="faint" style="font-size:12px">counts ×${c.weight}</span></div>
      <div class="chips" style="margin-top:4px">${[0, 1, 2, 3, 4, 5].map((n) => chip(c, n, String(n))).join('')}</div></div>`).join('')}
    ${o.notes ? `<div class="note" style="margin-top:8px">${esc(o.notes)}</div>` : ''}
    <div class="actions" style="margin-top:10px">
      ${picked ? '' : `<button class="btn small primary" data-pick="${o.id}">Pick this one</button>`}
      <button class="btn small" data-opt-edit="${o.id}">Edit</button></div>
  </div>`;
}

async function decisionSheet(id, keepScroll = false) {
  const top = keepScroll ? $('#sheet-body').scrollTop : 0;
  const [d, who] = await Promise.all([get(`api/decisions/${id}`), whoAmI()]);
  const reopen = (keep = true) => decisionSheet(id, keep);
  const ranked = [...d.options].sort((a, b) => a.rank - b.rank);
  const picked = d.options.find((o) => o.id === d.picked_option_id);
  const watchQ = d.watch_query || (picked && picked.name);
  const dealsLink = who.deals && watchQ ? `../deals/#watching?q=${encodeURIComponent(watchQ)}${d.watch_target != null ? `&target=${encodeURIComponent(d.watch_target)}` : ''}` : null;
  openSheet(d.title, `
    <p><span class="tag ${d.status === 'decided' ? 'good' : ''}">${DECISION_STATUS[d.status]}</span>
      <span class="muted">${[d.project && `for ${d.project.name}`, d.created_by && `started by ${d.created_by}`, d.decided_on && `decided ${fmtDate(d.decided_on)}`].filter(Boolean).map((x) => ` · ${esc(x)}`).join('')}</span></p>
    ${d.problem ? `<div class="note">${esc(d.problem)}</div>` : ''}
    ${d.constraints ? `<div class="note" style="margin-top:8px"><b>Limits:</b> ${esc(d.constraints)}</div>` : ''}
    ${picked ? `<div class="card" style="padding:14px 16px;margin:12px 0">
      <div class="faint" style="font:700 11px var(--sans);text-transform:uppercase;letter-spacing:.1em">We picked</div>
      <div style="font:800 22px var(--display);margin-top:2px">${esc(picked.name)}${picked.installed != null ? ` <span class="money muted" style="font-size:16px">${money(Math.round(picked.installed))} installed</span>` : ''}</div>
      ${d.why ? `<p style="margin:6px 0 0"><b>Why:</b> ${esc(d.why)}</p>` : ''}
      ${d.change_mind ? `<p style="margin:6px 0 0"><b>What would change our mind:</b> ${esc(d.change_mind)}</p>` : ''}
      <div class="actions" style="margin-top:10px">
        ${d.item ? `<button class="btn small" data-item="${d.item.id}">In Things: ${esc(d.item.name)}</button>` : '<button class="btn small primary" id="d-things">Add to Things</button>'}
        <button class="btn small" id="d-reopen">Reopen</button></div></div>` : ''}
    <div class="actions" style="margin-top:12px">
      <button class="btn primary" id="d-opt">+ Option</button><button class="btn" id="d-crit">+ What matters</button><button class="btn" id="d-edit">Edit</button></div>

    <h3 class="sub-head">What matters</h3>
    ${d.criteria.length ? `<div class="card flush"><ul class="list">${d.criteria.map((c) => `<li><button class="row" data-crit="${c.id}">
      <span class="main"><span class="title">${esc(c.name)}</span><br><span class="sub">${c.kind === 'must' ? 'Must have: an option without it is out' : `Nice to have · counts ×${c.weight}`}</span></span></button></li>`).join('')}</ul></div>`
      : '<p class="muted">Add the must-haves first (it fits, it is in budget), then the nice-to-haves with how much each counts.</p>'}

    <h3 class="sub-head">Options <span class="muted" style="text-transform:none;letter-spacing:0">(best first: every must met, then score, then price)</span></h3>
    ${ranked.length ? ranked.map((o) => optionCard(d, o)).join('') : '<p class="muted">No options yet.</p>'}

    <h3 class="sub-head">Watching the price</h3>
    <p style="margin:0 0 8px">${d.watch_query || d.watch_target != null ? `${esc(d.watch_query || '')}${d.watch_target != null ? ` at or under ${money(d.watch_target)}` : ''}` : '<span class="muted">No price to watch for yet.</span>'}</p>
    <div class="actions"><button class="btn small" id="d-watch">Set what to watch</button>${dealsLink ? `<a class="btn small" href="${esc(dealsLink)}">Watch in Deals →</a>` : ''}</div>

    <h3 class="sub-head">Quotes, spec sheets, photos</h3>
    ${filesHtml(d.files, 'decision', d.id)}`);
  $('#sheet-body').scrollTop = top;
  const body = $('#sheet-body');
  wireFiles(body, reopen);
  $('#d-edit').onclick = () => decisionForm(d, reopen);
  $('#d-opt').onclick = () => optionForm(d, null, reopen);
  $('#d-crit').onclick = () => criterionForm(d, null, reopen);
  $('#d-watch').onclick = () => watchForm(d, reopen);
  for (const b of $$('[data-crit]', body)) b.onclick = () => criterionForm(d, d.criteria.find((c) => c.id === Number(b.dataset.crit)), reopen);
  for (const b of $$('[data-opt-edit]', body)) b.onclick = () => optionForm(d, d.options.find((o) => o.id === Number(b.dataset.optEdit)), reopen);
  for (const b of $$('[data-pick]', body)) b.onclick = () => pickForm(d, d.options.find((o) => o.id === Number(b.dataset.pick)), reopen);
  for (const b of $$('[data-item]', body)) b.onclick = async () => { await itemSheet(b.dataset.item); sheetBack = reopen; };
  // Tap a score to set it, tap it again to clear it.
  for (const b of $$('[data-score]', body)) b.onclick = async () => {
    const [option_id, criterion_id, n] = b.dataset.score.split(':').map(Number);
    await api('PUT', `api/decisions/${d.id}/scores`, { option_id, criterion_id, score: b.getAttribute('aria-pressed') === 'true' ? null : n });
    reopen();
  };
  const tt = $('#d-things'); if (tt) tt.onclick = async () => { const r = await api('POST', `api/decisions/${d.id}/to-things`, {}); toast('Added to Things'); await itemSheet(r.id); sheetBack = reopen; };
  const ro = $('#d-reopen'); if (ro) ro.onclick = async () => {
    const was = d.picked_option_id;
    await api('POST', `api/decisions/${d.id}/decide`, { option_id: null });
    toast('Reopened', async () => { await api('POST', `api/decisions/${d.id}/decide`, { option_id: was }); reopen(); });
    reopen();
  };
}

// ------------------------------------------------------------------ pets

const PET_KINDS = [['vaccine', 'Vaccine'], ['medication', 'Medication'], ['visit', 'Vet visit'], ['grooming', 'Grooming'], ['other', 'Other']];
const PET_KIND_LABEL = Object.fromEntries(PET_KINDS);
const EXP_FIELDS = [
  { name: 'changed_on', label: 'Date of the change', type: 'date', required: true },
  { name: 'name', label: 'What changed', required: true, placeholder: 'New kitchen, homelab on the N150...' },
  { name: 'note', label: 'Note', type: 'textarea' },
];
let expSuggest = [], expAway = [];
const PET_FIELDS = [
  { name: 'name', label: 'Name', required: true },
  { name: 'species', label: 'Kind of pet', type: 'select', options: ['Dog', 'Cat', 'Other'] },
  { name: 'breed', label: 'Breed' },
  { name: 'birthday', label: 'Birthday (or about)', type: 'date' },
  { name: 'weight_lb', label: 'Weight (lb)', type: 'number' },
  { name: 'vet', label: 'Vet' },
  { name: 'vet_phone', label: 'Vet phone', type: 'tel' },
  { name: 'passed_on', label: 'Passed away on (leave blank)', type: 'date' },
  { name: 'notes', label: 'Notes', type: 'textarea', placeholder: 'Food, allergies, medications, anything the sitter should know. No account or policy numbers.' },
];
const petDuePill = (r) => {
  if (r.status === 'none') return '<span class="tag">Done</span>';
  const d = r.days_left;
  const txt = d < 0 ? `${-d}d late` : d === 0 ? 'Today' : d <= 30 ? `In ${d}d` : fmtDate(r.due_on);
  return `<span class="tag ${TONE[r.status] || ''}">${txt}</span>`;
};

async function petSheet(id) {
  const { pets } = await get('api/pets');
  const p = pets.find((x) => x.id === Number(id));
  if (!p) return closeSheet();
  const reopen = () => petSheet(id);
  openSheet(p.name, `
    <p class="muted">${esc([p.species, p.breed, p.age, p.weight_lb != null ? `${p.weight_lb} lb` : null, p.passed_on ? `passed ${fmtDate(p.passed_on)}` : null].filter(Boolean).join(' · '))}</p>
    ${p.vet || p.vet_phone ? `<dl class="kv"><dt>Vet</dt><dd>${esc(p.vet || '')}${p.vet_phone ? ` · <a href="tel:${esc(p.vet_phone)}">${esc(p.vet_phone)}</a>` : ''}</dd></dl>` : ''}
    ${p.notes ? `<div class="note">${esc(p.notes)}</div>` : ''}
    <div class="actions" style="margin:12px 0">
      <button class="btn primary" id="p-rem">Add a reminder</button>
      <button class="btn" id="p-log">Log a visit</button>
      <button class="btn" id="p-edit">Edit</button>
    </div>
    <h3 class="sub-head">Coming up</h3>
    ${p.reminders.length ? `<ul class="list">${p.reminders.map((r) => `<li><div class="row">
        <button class="row" data-prem="${r.id}"><span class="main"><span class="title">${esc(r.title)}</span><br><span class="sub">${esc([PET_KIND_LABEL[r.kind], r.due_on ? fmtDate(r.due_on) : null, r.every_months ? `every ${r.every_months} months` : null].filter(Boolean).join(' · '))}</span></span></button>
        <span class="end">${petDuePill(r)}${r.due_on ? `<button class="btn small primary" data-pdone="${r.id}">Done</button>` : ''}</span></div></li>`).join('')}</ul>`
      : '<p class="muted">No reminders yet.</p>'}
    <h3 class="sub-head">History</h3>
    ${p.log.length ? `<table class="table">${p.log.map((l) => `<tr>
        <td>${fmtDate(l.done_on)} <span class="muted">· ${esc(l.title)}${l.done_by ? ` · ${esc(l.done_by)}` : ''}</span>${l.notes ? `<br><span class="muted">${esc(l.notes)}</span>` : ''}</td>
        <td class="r money">${l.cost != null ? money(l.cost) : ''}</td>
        <td class="r"><button class="btn small" data-plog="${l.id}">Remove</button></td></tr>`).join('')}</table>` : '<p class="muted">Nothing logged yet.</p>'}
  `);
  const body = $('#sheet-body');
  $('#p-edit').onclick = () => openForm(`Edit ${p.name}`, PET_FIELDS, p, async (v) => {
    await api('PUT', `api/pets/${p.id}`, v); toast('Saved'); reopen();
  }, async () => { await api('DELETE', `api/pets/${p.id}`); toast('Deleted'); closeSheet(); });
  sheetBack = null;
  $('#p-rem').onclick = () => petReminderForm(p, null, reopen);
  $('#p-log').onclick = () => openForm(`Log a visit for ${p.name}`, [
    { name: 'title', label: 'What', required: true, placeholder: 'Annual checkup, nail trim…' },
    { name: 'kind', label: 'Kind', type: 'select', options: PET_KINDS, default: 'visit' },
    { name: 'done_on', label: 'Date', type: 'date', required: true, default: todayIso() },
    { name: 'cost', label: 'Cost (optional)', type: 'number' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ], {}, async (v) => { await api('POST', `api/pets/${p.id}/log`, v); toast('Logged'); reopen(); });
  for (const b of $$('[data-prem]', body)) b.onclick = () => petReminderForm(p, p.reminders.find((r) => r.id === Number(b.dataset.prem)), reopen);
  for (const b of $$('[data-pdone]', body)) b.onclick = () => {
    const r = p.reminders.find((x) => x.id === Number(b.dataset.pdone));
    openForm(`Done: ${p.name}, ${r.title}`, [
      { name: 'date', label: 'Date', type: 'date', required: true, default: todayIso() },
      { name: 'cost', label: 'Cost (optional)', type: 'number' },
      { name: 'notes', label: 'Notes', type: 'textarea' },
    ], {}, async (v) => {
      const res = await api('POST', `api/pet-reminders/${r.id}/done`, v);
      toast(res.due_on ? `Done. Next ${fmtDate(res.due_on)}` : 'Done', async () => { await api('DELETE', `api/pet-log/${res.id}`); reopen(); });
      reopen();
    });
    sheetBack = reopen;
  };
  for (const b of $$('[data-plog]', body)) b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Sure?'; return; }
    await api('DELETE', `api/pet-log/${b.dataset.plog}`); reopen();
  };
}

function petReminderForm(p, r, back) {
  const editing = Boolean(r);
  openForm(editing ? `Edit reminder` : `New reminder for ${p.name}`, [
    { name: 'title', label: 'What', required: true, placeholder: 'Rabies vaccine, heartworm pill…' },
    { name: 'kind', label: 'Kind', type: 'select', options: PET_KINDS },
    { name: 'due_on', label: 'Due', type: 'date', required: true },
    { name: 'every_months', label: 'Repeats every (months, blank = once)', type: 'number' },
    { name: 'cost', label: 'Usual cost (optional)', type: 'number' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ], r || { kind: 'vaccine' }, async (v) => {
    if (editing) await api('PUT', `api/pet-reminders/${r.id}`, v);
    else await api('POST', 'api/pet-reminders', { ...v, pet_id: p.id });
    toast('Saved'); back();
  }, editing ? async () => { await api('DELETE', `api/pet-reminders/${r.id}`); toast('Deleted'); back(); } : null);
  sheetBack = back;
}

// ------------------------------------------------------------------ views

const recentRow = (c) => `<li><button class="row" data-task="${c.task_id}">
  <span class="main"><span class="title">${esc(c.title)}</span><br><span class="sub">${fmtDate(c.done_on)}${c.done_by ? ` · ${esc(c.done_by)}` : ''}</span></span>
  ${c.cost != null ? `<span class="end money">${money(c.cost)}</span>` : ''}</button></li>`;

// Warranty walks (2026-12-11, src/walks.js): #walk/<id> is the task's own page: every thing in it with its "test every feature" steps,
// tick boxes for the walk (on this screen only, not saved), Mark done and Print. Prints cleanly (styles.css .walk-page print rules).
const walkDays = (n) => (n < 0 ? 'ended' : n === 0 ? 'ends today' : `ends in ${n} day${n === 1 ? '' : 's'}`);
const STEP_SOURCE = { yours: 'Your checklist', drafted: 'Drafted from the manual: check it', starter: 'A starter list until the manual look-up drafts one' };
const views = {
  async walk() {
    const id = Number((location.hash.split('/')[1] || '').replace(/\D/g, ''));
    if (!id) return '<div class="empty">No walk picked. Walks appear on Today 60 days before a warranty ends.</div>';
    const w = await get(`api/walks/${id}`);
    const thing = (it) => `<section class="card walk-thing">
        <h3>${esc(it.name)}</h3>
        <p class="sub">${esc([it.brand, it.model].filter(Boolean).join(' '))}${it.room ? ` · ${esc(it.room)}` : ''} · warranty ${esc(walkDays(it.days_left))} (${fmtDate(it.warranty_until)})</p>
        <ul class="walk-steps">${it.steps.map((s, n) => `<li><label><input type="checkbox" id="ws-${it.id}-${n}"> <span>${esc(s)}</span></label></li>`).join('')}</ul>
        <p class="muted small-note">${esc(STEP_SOURCE[it.source] || '')}${it.manual_url ? ` · <a class="print-url" href="${esc(it.manual_url)}" target="_blank" rel="noopener">Manual</a>` : ''}
          <button class="btn small no-print" data-item="${it.id}">Edit steps</button></p>
      </section>`;
    return `<div class="walk-page">
      <div class="toolbar no-print"><a class="btn" href="#today">← Today</a><span class="grow"></span>
        <button class="btn" id="walk-print">Print</button>
        ${w.done_on ? `<button class="btn" id="walk-undo">Not done yet</button>` : `<button class="btn primary" id="walk-done">Mark done</button>`}</div>
      <h2>${esc(w.title)}</h2>
      <p class="walk-lede">${w.done_on ? `Done ${fmtDate(w.done_on)}${w.done_by ? ` by ${esc(w.done_by)}` : ''}.` : `Due ${fmtDate(w.due_on)}.`}
        Try every feature while repairs are still free. Anything wrong: call it in before the warranty ends and note it on the thing.</p>
      ${w.items.map(thing).join('')}
      <p class="print-only">Printed from House · ${fmtDate(new Date().toISOString().slice(0, 10))}</p></div>`;
  },

  // House experiments (2026-12-12): Alex + Sam only (the server says 403 to anyone else). Reached from the Projects tab.
  async experiments() {
    const m = await whoAmI();
    if (!m.adult) return '<div class="empty">Experiments are for Alex and Sam.</div>';
    const { experiments: ex, suggestions: sg, away = [] } = await get('api/experiments');
    expAway = away;
    const tone = (v) => (!v.beyond ? '' : v.kwh_per_day > 0 ? 'warn' : 'good');
    // House alone (2026-12-12): made by itself from a Trips trip with all five away; guess vs actual, then what the five of us add.
    const aloneCard = (e) => {
      const v = e.verdict, days = `${fmtDate(e.changed_on)} to ${fmtDate(e.ends_on)}`;
      const guess = e.guess_kwh != null ? `${Math.round(e.guess_kwh)} kWh a day` : 'none yet';
      const body = v ? `<p class="exp-verdict"><b>The empty house used about ${Math.round(v.actual_kwh)} kWh a day</b>${e.guess_kwh != null ? ` <span class="muted">(guess: ${Math.round(e.guess_kwh)})</span>` : ''}</p>
          <p class="sub">On the same weather the house with all of you home would have used about ${Math.round(v.expected_kwh)}, so the five of you add about <b>${Math.round(v.expected_kwh - v.actual_kwh)}</b>.
          <span class="chip">${esc(v.confidence)} confidence</span> ${e.result.compared} of ${e.result.days} empty days compared</p>`
        : e.judged ? `<p class="sub">No verdict: ${esc(e.reason || 'not enough data')} · guess: ${esc(guess)}</p>`
        : `<p class="sub">Guess: <b>${esc(guess)}</b> <button class="btn small" data-exp-guess="${e.id}" data-guess="${e.guess_kwh ?? ''}">${e.guess_kwh != null ? 'Change' : 'Guess'}</button> · verdict on ${fmtDate(e.ready_on)}</p>`;
      return `<li class="exp"><div class="grow"><div class="title">${esc(e.name)} <span class="muted">· ${days}</span></div>
          <p class="sub">Everyone away: nobody home on these days. Made by itself from Trips.</p>${body}</div>
          <button class="btn small" data-exp-del="${e.id}" aria-label="Remove ${esc(e.name)}">Remove</button></li>`;
    };
    const card = (e) => {
      const v = e.verdict;
      const body = v ? `<p class="exp-verdict"><b>${esc(v.text)}</b></p>
          <p class="sub"><span class="tag ${tone(v)}">${v.beyond ? (v.kwh_per_day > 0 ? 'Uses more' : 'Uses less') : 'No clear change'}</span>
          <span class="chip">${esc(v.confidence)} confidence</span> ${e.result.compared} same-weather days, against about ${Math.round(v.usual_kwh)} kWh a day before</p>`
        : e.judged ? `<p class="sub">No verdict: ${esc(e.reason || 'not enough data')}</p>`
        : `<p class="sub">Verdict on ${fmtDate(e.ready_on)}, once 28 days of use are in.</p>`;
      const trips = e.trips && e.trips.length ? `<p class="sub">Also in these weeks: ${e.trips.map((t) => `${esc(t.name)} (${fmtDate(t.start_on)} to ${fmtDate(t.end_on)})`).join(', ')}. Use moves when the house is empty.</p>` : '';
      return `<li class="exp"><div class="grow"><div class="title">${esc(e.name)} <span class="muted">· ${fmtDate(e.changed_on)}</span></div>
          ${e.note ? `<p class="sub">${esc(e.note)}</p>` : ''}${body}${trips}</div>
          <button class="btn small" data-exp-del="${e.id}" aria-label="Remove ${esc(e.name)}">Remove</button></li>`;
    };
    const sug = sg.length ? `<section class="section"><div class="section-head"><h2>Worth judging?</h2><span class="meta">${sg.length}</span></div>
        <div class="card flush"><ul class="list">${sg.map((s) => `<li class="row"><div class="grow"><div class="title">${esc(s.name)}</div><div class="sub">${esc(s.why)} · ${fmtDate(s.changed_on)}</div></div>
          <span class="end"><button class="btn small primary" data-exp-add="${esc(s.source)}">Judge it</button> <button class="btn small" data-exp-skip="${esc(s.source)}">No</button></span></li>`).join('')}</ul></div></section>` : '';
    expSuggest = sg;
    // House alone, step 2: the meter found days nobody seems to have been home; each is asked once.
    const awayHtml = away.length ? `<section class="section"><div class="section-head"><h2>Was this a trip?</h2><span class="meta">${away.length}</span></div>
        <div class="card flush"><ul class="list">${away.map((a) => `<li class="row"><div class="grow"><div class="title">${fmtDate(a.from_on)} to ${fmtDate(a.to_on)}</div>
          <div class="sub">The meter says nobody was home: ${a.days} days at about ${Math.round(a.avg_kwh)} kWh a day, against ${Math.round(a.normal_kwh)} on normal days with that weather.</div></div>
          <span class="end"><button class="btn small primary" data-away-yes="${a.id}">Yes</button> <button class="btn small" data-away-no="${a.id}">No</button></span></li>`).join('')}</ul></div></section>` : '';
    return `<div class="toolbar"><a class="btn" href="#projects">← Projects</a><span class="grow" style="flex:1"></span><button class="btn primary" id="new-exp">Mark a change</button></div>
      ${awayHtml}
      <p class="muted">A change to the house, judged 28 days later from the electric use on days with the same weather as the 6 weeks before it. When a trip takes all five of you away for 2+ full days, a "House alone" one appears by itself. The confidence says how far to trust it.</p>
      <section class="section"><div class="section-head"><h2>Experiments</h2><span class="meta">${ex.length}</span></div>
      ${ex.length ? `<div class="card flush"><ul class="list">${ex.map((e) => (e.kind === 'alone' ? aloneCard(e) : card(e))).join('')}</ul></div>` : '<div class="empty">Nothing marked yet.</div>'}</section>
      ${sug}`;
  },

  async pets() {
    const { pets } = await get('api/pets');
    const card = (p) => {
      const next = p.reminders.find((r) => r.due_on);
      return `<li><div class="row"><button class="row" data-pet="${p.id}"><span class="main"><span class="title">${esc(p.name)}</span><br>
        <span class="sub">${esc([p.species, p.breed, p.age].filter(Boolean).join(' · ') || 'Tap to add details')}${next ? ` · next: ${esc(next.title)}` : ''}</span></span></button>
        <span class="end">${next ? petDuePill(next) : ''}</span></div></li>`;
    };
    const live = pets.filter((p) => !p.passed_on), gone = pets.filter((p) => p.passed_on);
    return `<div class="toolbar"><button class="btn primary" id="new-pet">Add a pet</button></div>
      ${live.length ? `<div class="card flush"><ul class="list">${live.map(card).join('')}</ul></div>` : '<div class="empty">No pets yet. Add one, or approve a vet reminder from Today: the pet is made for you.</div>'}
      ${gone.length ? `<h3 class="sub-head">Remembered</h3><div class="card flush"><ul class="list">${gone.map(card).join('')}</ul></div>` : ''}`;
  },

  async today() {
    const s = await get('api/summary');
    const unstarted = s.tasks.filter((t) => t.status === 'unstarted');
    // v3: the headline card is the job that needs you next (HouseV3.nextUp); the list below holds the rest, so nothing is shown twice.
    const top = HouseV3.nextUp(s.tasks), sch = HouseV3.schedule(s.tasks);
    const now = s.tasks.filter((t) => (t.status === 'overdue' || t.status === 'soon') && t !== top);
    const when = top ? (top.days_left < 0 ? `${-top.days_left} day${top.days_left === -1 ? '' : 's'} late` : top.days_left === 0 ? 'due today' : `due in ${top.days_left} day${top.days_left === 1 ? '' : 's'}`) : '';
    const counts = now.length ? `<span class="v3-num">${now.length}</span> more to do` : '';
    const hero = `<section class="v3-hero">
        <div><div class="v3-k">${!top ? 'Upkeep' : top.status === 'overdue' ? 'Overdue' : top.status === 'soon' ? 'Due soon' : 'All caught up · next'}</div>
          <h2>${top ? esc(top.title) : 'No job has a clock yet'}</h2>
          <p>${top ? `<b>${esc(when)}</b> · ${esc(top.every)}${top.item_name ? ` · ${esc(top.item_name)}` : ''}${counts ? ` · ${counts}` : ''}` : 'Start the clocks below so House knows when each job is due.'}</p>
          ${top ? `<div class="actions hero-go"><button class="btn primary small" data-done="${top.id}">Done</button><button class="btn small" data-task="${top.id}">Details</button></div>` : ''}</div>
        ${sch.started ? `<div class="v3-side">${familyUI.ring(sch.pct, `${sch.onTime} of ${sch.started} jobs on schedule`)}<span>${sch.onTime} of ${sch.started} on schedule</span></div>` : ''}
        ${unstarted.length ? `<div class="v3-wide"><details class="v3-more"><summary>${unstarted.length} job${unstarted.length === 1 ? '' : 's'} with no clock yet</summary>
          <p class="muted small-note">Say roughly when each was last done and House works out when it is due.</p><button class="btn small" id="startClocks">Start the clocks</button>
          <div class="card flush" style="margin-top:10px"><ul class="list">${unstarted.map((t) => taskRow(t, { quick: true })).join('')}</ul></div></details></div>` : ''}
      </section>`;
    // Two columns on a wide screen (jobs and warranties left, projects and history right); one when the left would be empty.
    const left = `${now.length ? `<section class="section">
        <div class="section-head"><h2>Also needs doing</h2><span class="meta">${now.length}</span></div>
        <div class="card flush"><ul class="list">${now.map((t) => taskRow(t, { quick: true })).join('')}</ul></div>
      </section>` : ''}

      ${(s.walks || []).length ? `<section class="section">
        <div class="section-head"><h2>Warranty walks</h2><span class="meta">try every feature while repairs are free</span></div>
        <div class="card flush"><ul class="list">${s.walks.map((w) => `<li><a class="row" href="#walk/${w.id}">
          <span class="main"><span class="title">${esc(w.title)}</span><br><span class="sub">Due ${fmtDate(w.due_on)} · first warranty ends ${fmtDate(w.first_end)}</span></span>
          <span class="end"><span class="tag warn">${w.count} thing${w.count === 1 ? '' : 's'}</span></span></a></li>`).join('')}</ul></div>
      </section>` : ''}

      ${s.warranties.length ? `<section class="section">
        <div class="section-head"><h2>Warranties</h2><span class="meta">ending within 90 days</span></div>
        <div class="card flush"><ul class="list">${s.warranties.map((w) => `<li><button class="row" data-item="${w.id}">
          <span class="main"><span class="title">${esc(w.name)}</span><br><span class="sub">${esc([w.brand, w.model].filter(Boolean).join(' '))}</span></span>
          <span class="end"><span class="tag ${w.days_left < 0 ? 'bad' : 'warn'}">${w.days_left < 0 ? `ended ${fmtDate(w.warranty_until)}` : `ends ${fmtDate(w.warranty_until)}`}</span></span>
        </button></li>`).join('')}</ul></div>
      </section>` : ''}`;
    const right = `<section class="section">
        <div class="section-head"><h2>Projects</h2><a class="meta" href="#projects">Rank them →</a></div>
        <div class="card flush"><ul class="list">
          ${s.projects.map((p) => `<li><button class="row" data-project="${p.id}"><span class="main"><span class="title">${esc(p.name)}</span>
            <span class="sub">In progress${p.open_todos ? ` · ${p.open_todos} to-do${p.open_todos === 1 ? '' : 's'}` : ''}</span></span><span class="end money">${estText(p)}</span></button></li>${projectLink(p)}`).join('')}
          <li><a class="row" href="#projects"><span class="main"><span class="title">Project backlog</span>
            <span class="sub">${s.backlog.open} open · ${short$(s.backlog.est_low)}–${short$(s.backlog.est_high)} in total</span></span><span class="end money">≈ ${short$(s.backlog.est_total)}</span></a></li>
        </ul></div>
      </section>

      ${s.recent.length ? `<section class="section">
        <div class="section-head"><h2>Recently done</h2></div>
        <div class="card flush"><ul class="list">${s.recent.slice(0, 3).map(recentRow).join('')}</ul></div>
        ${s.recent.length > 3 ? `<details class="v3-more"><summary>${s.recent.length - 3} more</summary><div class="card flush"><ul class="list">${s.recent.slice(3).map(recentRow).join('')}</ul></div></details>` : ''}
      </section>` : ''}`;
    return hero + (left.trim() ? `<div class="v3-cols"><div>${left}</div><div>${right}</div></div>` : `<div class="v3-solo">${right}</div>`);
  },

  async upkeep() {
    const [tasks, costs, who] = await Promise.all([get('api/tasks'), get('api/costs').catch(() => ({ years: [] })), whoAmI()]);
    const groups = ['overdue', 'soon', 'unstarted', 'ok', 'waiting', 'snoozed'];
    const names = [...new Set(tasks.map((t) => t.assignee).filter(Boolean))];
    const keep = (t) => taskWho === 'all' || (taskWho === 'mine' ? t.assignee === who.name : taskWho === 'none' ? !t.assignee : t.assignee === taskWho);
    const active = tasks.filter((t) => t.active && keep(t));
    const paused = tasks.filter((t) => !t.active);
    return `
      <div class="toolbar"><input type="search" id="q" placeholder="Filter tasks" aria-label="Filter tasks">
        ${names.length ? `<select id="tf-who" aria-label="Whose tasks"><option value="all">Everyone's</option>${who.name && names.includes(who.name) ? '<option value="mine">Mine</option>' : ''}${names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}<option value="none">Unassigned</option></select>` : ''}
        <button class="btn" id="sweep-toggle" aria-pressed="${sweep}">${sweep ? 'Stop ticking' : 'Tick several'}</button>
        <button class="btn primary" id="new-task">+ Task</button></div>
      ${sweep ? `<p class="muted small-note">Tick the jobs you did, then Log. Jobs never logged before need a date, so use their own Log button.</p>` : ''}
      ${groups.map((g) => {
        const list = active.filter((t) => t.status === g);
        return list.length ? `<section class="section" data-group>
          <div class="section-head"><h2>${STATUS_LABEL[g]}</h2><span class="meta">${list.length}</span></div>
          <div class="card flush"><ul class="list">${list.map((t) => taskRow(t, { quick: !sweep && g !== 'ok' && g !== 'snoozed' && g !== 'waiting', pick: sweep && sweepable(t) })).join('')}</ul></div></section>` : '';
      }).join('')}
      ${sweep ? `<div class="sweepbar"><button class="btn primary" id="sweep-go" ${sweepSel.size ? '' : 'disabled'}>Log ${sweepSel.size} done today</button></div>` : ''}
      ${costs.years.length ? `<details class="section"><summary class="section-head"><h2>What upkeep has cost</h2><span class="meta">${costs.years.slice(0, 3).map((y) => `${y.year} ${money(y.total)}`).join(' · ')}</span></summary>
        ${costs.years.slice(0, 4).map((y) => `<div class="card"><h3 class="sub-head">${esc(y.year)} · ${money(y.total)}</h3><table class="table">${y.items.slice(0, 8).map((i) => `<tr><td>${esc(i.name)} <span class="muted">· ${i.n} job${i.n === 1 ? '' : 's'}</span></td><td class="r money">${money(i.total)}</td></tr>`).join('')}</table></div>`).join('')}
        <p class="muted small-note">From the cost typed when a task was logged. Skipped and estimated entries carry no cost.</p></details>` : ''}
      ${paused.length ? `<section class="section" data-group><div class="section-head"><h2>Paused</h2></div>
        <div class="card flush"><ul class="list">${paused.map((t) => taskRow(t)).join('')}</ul></div></section>` : ''}`;
  },

  async things() {
    const [items, finds, rc, fc, orph, pf, storeParts] = await Promise.all([get('api/items'), get('api/finds').catch(() => ({ pending: [], status: {} })),
      get('api/recalls').catch(() => ({ pending: [], mine: [], status: null })), get('api/replacements').catch(() => null), get('api/files/orphans').catch(() => null),
      get('api/part-finds').catch(() => ({ pending: [] })), get('api/parts').catch(() => ({ parts: [] })), get('api/plan-rooms').then((p) => (LISTS.plan = p)).catch(() => null)]);
    partsCache = (storeParts && storeParts.parts) || [];
    // HS2-11: say so when a file record has no file on disk (a receipt that cannot open) or a file on disk has no record (taking up room).
    const orphanNote = orph && (orph.missing.length || orph.stray.length) ? ` <span class="warn">Files: ${orph.missing.length ? orph.missing.length + ' listed but missing from disk' : ''}${orph.missing.length && orph.stray.length ? ', ' : ''}${orph.stray.length ? orph.stray.length + ' on disk with no record' : ''}.</span>` : '';
    itemsCache = items;
    const active = items.filter((i) => !i.retired_on);
    const retired = items.filter((i) => i.retired_on);
    const cats = [...new Set(active.map((i) => i.category))];
    const row = (i) => `<li><button class="row" data-item="${i.id}">
      <span class="main"><span class="title">${esc(i.name)}</span><br>
      <span class="sub">${esc([i.room, [i.brand, i.model].filter(Boolean).join(' '), warrantyText(i)].filter(Boolean).join(' · ') || 'No details yet')}</span></span>
      <span class="end">${i.file_count ? `<span class="muted">📎${i.file_count}</span>` : ''}</span></button></li>`;
    const fs = finds.status || {};
    const findRow = (f) => `<li><div class="row"><span class="main"><span class="title">${esc(f.name)}</span><br>
      <span class="sub">Found ${esc(f.summary)}${f.warranty_months ? ` (the maker's usual term: check your receipt${f.will_set.warranty_until ? `; would end ${fmtDate(f.will_set.warranty_until)}` : ''})` : ''}${f.manual_url ? ` · <a href="${esc(f.manual_url)}" target="_blank" rel="noopener">manual</a>` : ''}</span></span>
      <span class="end"><button class="btn small primary" data-find-apply="${f.id}">Add</button> <button class="btn small" data-find-dismiss="${f.id}">Dismiss</button></span></div></li>`;
    const shown = (finds.pending || []).filter((f) => Object.keys(f.will_set || {}).length);
    return `
      <div class="toolbar"><input type="search" id="q" placeholder="Search name, brand, model, serial" aria-label="Search"><button class="btn primary" id="new-item">+ Thing</button></div>
      ${rc.pending.length ? `<section class="section"><div class="section-head"><h2>Possible recalls</h2><span class="meta">${rc.pending.length} to check</span></div>
        <p class="muted" style="font-size:13px;margin:0 2px 8px">The same brand and kind of thing (or its model number) is in a government recall. Open the recall, compare the model numbers and dates, then say whether it is ours.</p>
        <div class="card flush"><ul class="list">${rc.pending.map((m) => recallRow(m)).join('')}</ul></div></section>` : ''}
      ${rc.mine.length ? `<section class="section"><div class="section-head"><h2>Recalls that apply</h2><span class="meta">${rc.mine.length}</span></div>
        <div class="card flush"><ul class="list">${rc.mine.map((m) => recallRow(m)).join('')}</ul></div></section>` : ''}
      ${shown.length ? `<section class="section"><div class="section-head"><h2>Paperwork found</h2><span class="meta">${shown.length}</span></div>
        <div class="card flush"><ul class="list">${shown.map(findRow).join('')}</ul></div></section>` : ''}
      ${(pf.pending || []).length ? `<section class="section"><div class="section-head"><h2>Parts found</h2><span class="meta">${pf.pending.length}</span></div>
        <div class="card flush"><ul class="list">${pf.pending.map(partFindRow).join('')}</ul></div></section>` : ''}
      ${partsCache.length ? `<section class="section"><div class="section-head"><h2>Parts for the store</h2><span class="meta">${partsCache.length}</span></div>
        <p class="muted" style="font-size:13px;margin:0 2px 8px">Filters, bulbs and batteries for your things, by room. The size or number is what to read out at the shelf.</p>
        <div class="card flush"><ul class="list">${storeRows(partsCache)}</ul></div></section>` : ''}
      ${LISTS.plan.drawn && LISTS.plan.not_placed.length ? `<details class="section" id="not-placed"><summary class="section-head"><h2>Not placed on the floor plan</h2><span class="meta">${LISTS.plan.not_placed.length}</span></summary>
        <p class="muted" style="font-size:13px;margin:0 2px 8px">These things have no room, or a room that is not drawn on the floor plan (like "Downstairs"). Open one, tap Edit and pick its room.</p>
        <div class="card flush"><ul class="list">${LISTS.plan.not_placed.map((i) => `<li><button class="row" data-item="${i.id}"><span class="main"><span class="title">${esc(i.name)}</span><br><span class="sub">${esc(i.room ? `Room now: ${i.room}` : 'No room yet')}</span></span></button></li>`).join('')}</ul></div></details>` : ''}
      ${fs.to_look_up ? `<p class="muted" style="font-size:13px;margin:0 2px 12px">${fs.to_look_up} thing${fs.to_look_up === 1 ? '' : 's'} with a brand and model but no manual or warranty date. A night job looks them up (five a night).
        <button class="btn small" id="look-paper" ${fs.waiting ? 'disabled' : ''}>${fs.waiting ? 'Looking…' : 'Look for paperwork now'}</button></p>` : ''}
      ${forecastHtml(fc)}
      ${cats.map((c) => `<section class="section" data-group><div class="section-head"><h2>${esc(c)}</h2></div>
        <div class="card flush"><ul class="list">${active.filter((i) => i.category === c).map(row).join('')}</ul></div></section>`).join('')}
      ${retired.length ? `<section class="section" data-group><div class="section-head"><h2>Retired</h2></div>
        <div class="card flush"><ul class="list">${retired.map(row).join('')}</ul></div></section>` : ''}
      <p class="muted" style="font-size:12.5px;margin-top:14px">${esc(recallStatus(rc.status))} <button class="btn small" id="open-lifecycle">Lifecycle timeline</button> <button class="btn small" id="open-trash">Recently deleted</button>${orphanNote}</p>`;
  },

  async inventory() {
    const inv = await loadRooms();
    return `
      <div class="tiles four" style="margin-bottom:14px">
        <div class="tile"><div class="v hi">${money(inv.total) || '$0'}</div><div class="l">to replace everything</div></div>
        <div class="tile"><div class="v">${inv.count}</div><div class="l">items</div></div>
        <div class="tile"><div class="v ${inv.unvalued ? 'warn' : ''}">${inv.unvalued}</div><div class="l">no value yet</div></div>
        <div class="tile"><div class="v ${inv.no_photo ? 'warn' : ''}">${inv.no_photo}</div><div class="l">no photo</div></div></div>
      <div class="toolbar"><button class="btn primary" id="new-room">+ Room</button>
        <a class="btn" href="api/inventory/export.html" target="_blank" rel="noopener">Printable / PDF</a>
        <a class="btn" href="api/inventory/export.csv">Spreadsheet (CSV)</a></div>
      <details class="v3-more" style="margin:0 2px 12px"><summary>How this works</summary><p class="muted" style="margin:4px 0 0">Walk each room, snap a photo of anything worth more than about $100, and put in a rough cost to replace it today. A copy goes to Google Drive every month.</p></details>
      <div class="v3-grid mini">${inv.rooms.map((r) => `<button type="button" class="v3-tile mini" data-room="${esc(r.name)}">
        <div class="v3-band"><span class="v3-icon" aria-hidden="true">${HouseV3.roomIcon(r.name)}</span></div>
        <div class="v3-body"><h3>${esc(r.name)}</h3>${r.walked_on ? `<span class="v3-pill good">Walked ${fmtDate(r.walked_on)}</span>` : ''}
          <p>${r.count ? `${r.count} item${r.count === 1 ? '' : 's'}${r.total ? ` · ${money(Math.round(r.total))}` : ''}` : 'Nothing yet'}</p></div></button>`).join('')}</div>`;
  },

  async projects() {
    const [all, m] = await Promise.all([get('api/projects'), whoAmI()]);
    const open = all.filter((p) => p.status === 'planning' || p.status === 'active');
    const sum = (l) => l.reduce((s, p) => s + midpoint(p), 0);
    const ps = all.filter((p) => (projFilter.status === 'all' ? p.status !== 'done' && p.status !== 'shelved' : p.status === projFilter.status)
      && (projFilter.method === 'all' || p.method === projFilter.method));
    const flat = projFilter.sort !== 'category';
    if (projFilter.sort === 'cheap') ps.sort((a, b) => midpoint(a) - midpoint(b) || a.name.localeCompare(b.name));
    if (projFilter.sort === 'costly') ps.sort((a, b) => midpoint(b) - midpoint(a) || a.name.localeCompare(b.name));
    const cats = [...PROJECT_CATEGORIES, null].map((c) => [c, ps.filter((p) => (p.category || null) === c)]).filter(([, l]) => l.length);
    const row = (p, showCat) => `<li><button class="row" data-project="${p.id}"><span class="main"><span class="title">${esc(p.name)}</span>
      <span class="sub">${[showCat ? p.category : null, p.method === 'diy' ? 'DIY' : p.method === 'contractor' ? 'Contractor' : null, p.status === 'active' ? 'In progress' : p.status === 'planning' ? null : p.status, p.open_todos ? `${p.open_todos} to-do${p.open_todos === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ') || '&nbsp;'}</span></span>
      <span class="end money">${estText(p) || '<span class="muted">no estimate</span>'}</span></button></li>${projectLink(p)}`;
    const sel = (id, opts, v) => `<select id="${id}" style="width:auto">${opts.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    return `
      <section class="section stats four">
        <div class="card stat"><div class="n">${open.length}</div><div class="l">open projects</div></div>
        <div class="card stat"><div class="n money">${short$(sum(open))}</div><div class="l">est. total</div></div>
        <div class="card stat"><div class="n money">${short$(sum(open.filter((p) => p.method === 'diy')))}</div><div class="l">DIY</div></div>
        <div class="card stat"><div class="n money">${short$(sum(open.filter((p) => p.method === 'contractor')))}</div><div class="l">contractor</div></div>
      </section>
      <div class="toolbar" style="margin-top:16px">
        ${sel('pf-sort', [['category', 'By category'], ['cheap', 'Cheapest first'], ['costly', 'Costliest first']], projFilter.sort)}
        ${sel('pf-status', [['all', 'Open'], ['active', 'In progress'], ['planning', 'Planned'], ['done', 'Done'], ['shelved', 'Shelved']], projFilter.status)}
        ${sel('pf-method', [['all', 'DIY + contractor'], ['diy', 'DIY'], ['contractor', 'Contractor']], projFilter.method)}
        <span style="flex:1"></span>${m.adult ? '<a class="btn" href="#experiments">Experiments</a>' : ''}<button class="btn primary" id="new-project">+ Project</button>
      </div>
      ${flat ? (ps.length ? `<section class="section"><div class="section-head"><h2>${projFilter.sort === 'cheap' ? 'Cheapest first' : 'Costliest first'}</h2><span class="meta">${ps.length} · ${short$(sum(ps))}</span></div>
          <div class="card flush"><ul class="list">${ps.map((p) => row(p, true)).join('')}</ul></div></section>` : '')
        : cats.map(([c, l]) => `<section class="section"><div class="section-head"><h2>${esc(c || 'Other')}</h2><span class="meta">${l.length} · ${short$(sum(l))}</span></div>
          <div class="card flush"><ul class="list">${l.map((p) => row(p, false)).join('')}</ul></div></section>`).join('')}
      ${!ps.length ? '<div class="empty" style="margin-top:16px">Nothing matches these filters.</div>' : ''}
      <p class="muted" style="font-size:12.5px;margin-top:14px">Each figure is a low–high estimate. Sorting and totals use the midpoint.</p>`;
  },

  async decisions() {
    const all = await get('api/decisions');
    const row = (d) => `<li><button class="row" data-decision="${d.id}"><span class="main"><span class="title">${esc(d.title)}</span><br>
      <span class="sub">${esc([d.status === 'decided' && d.picked_name ? `picked ${d.picked_name}` : `${d.options} option${d.options === 1 ? '' : 's'}`,
        d.decided_on ? fmtDate(d.decided_on) : `started ${fmtDate(d.created_at)}`].join(' · '))}</span></span></button></li>`;
    return `
      <div class="toolbar"><input type="search" id="q" placeholder="Filter decisions" aria-label="Filter decisions"><button class="btn primary" id="new-decision">+ Decision</button></div>
      <p class="muted" style="font-size:13px;margin:0 2px 12px">For anything worth comparing before buying: list what it must have and what would be nice, add the options with their installed price, score them, and keep why you picked one.</p>
      ${Object.entries(DECISION_STATUS).map(([k, label]) => {
        const l = all.filter((d) => d.status === k);
        return l.length ? `<section class="section" data-group><div class="section-head"><h2>${label}</h2><span class="meta">${l.length}</span></div>
          <div class="card flush"><ul class="list">${l.map(row).join('')}</ul></div></section>` : '';
      }).join('')}
      ${!all.length ? '<div class="empty">No decisions yet.</div>' : ''}`;
  },
};

// ------------------------------------------------------------------ router

let current = null;
// HS2-9: the "hardware store" copy. After every good load of the Things tab, the names, rooms, brands and model numbers (NOT prices, serial numbers or notes)
// are kept on THIS device; with no connection the page shows them read-only instead of an error. It is per device, replaced on every load, and cleared by
// "Forget this copy". On a shared phone it holds only what the Things list shows to anyone in the family.
const HW_KEY = 'house.hardware';
function saveHardware(items) {
  try { localStorage.setItem(HW_KEY, JSON.stringify({ at: new Date().toISOString(), parts: partsCache.map((p) => ({ kind: p.kind, name: p.name, spec: p.spec || '', item: p.item_name, room: p.room || '' })), items: items.filter((i) => !i.retired_on).map((i) => ({ name: i.name, room: i.room || '', brand: i.brand || '', model: i.model || '', qty: i.qty || 1 })) })); } catch { /* storage full or off */ }
}
function offlineParts(parts) {
  if (!Array.isArray(parts) || !parts.length) return '';
  return `<section class="section"><div class="section-head"><h2>Parts for the store</h2><span class="meta">${parts.length}</span></div><div class="card flush"><ul class="list">${parts.map((p) => `<li class="row"><div class="grow"><div class="title">${esc(KIND_LABEL[p.kind] || p.kind)}: ${esc(p.name)}${p.spec ? ` ${esc(p.spec)}` : ''}</div><div class="sub">${esc([p.item, p.room].filter(Boolean).join(' · '))}</div></div></li>`).join('')}</ul></div></section>`;
}
function offlineHardware() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(HW_KEY) || 'null'); } catch { d = null; }
  if (!d || !Array.isArray(d.items) || !d.items.length) return null;
  const when = new Date(d.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const rows = d.items.slice().sort((a, b) => (a.room || '').localeCompare(b.room || '') || a.name.localeCompare(b.name))
    .map((i) => `<li class="row"><div class="grow"><div class="title">${esc(i.name)}${i.qty > 1 ? ` x${i.qty}` : ''}</div><div class="sub">${esc([i.room, [i.brand, i.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || 'No brand or model saved')}</div></div></li>`).join('');
  return `<div class="banner warn" role="status"><b>You're offline.</b> This is the list of things as it was on ${esc(when)}: names, rooms, brands and model numbers only. <button type="button" class="btn small" id="hw-forget">Forget this copy</button> <button type="button" class="btn small" id="hw-retry">Try again</button></div>
    <section class="section"><div class="section-head"><h2>At the hardware store</h2><span class="meta">${d.items.length}</span></div><div class="card flush"><ul class="list">${rows}</ul></div></section>${offlineParts(d.parts)}`;
}

async function render() {
  // #decisions/12 (from hub search) opens that decision over the list.
  const [tab, arg] = (location.hash || '#today').slice(1).split('/');
  const name = views[tab] ? tab : 'today';
  for (const a of $$('.subtabs a')) a.classList.toggle('on', a.dataset.tab === (name === 'experiments' ? 'projects' : name));
  try {
    const html = await views[name]();
    view.innerHTML = html;
    if (name === 'things' && Array.isArray(itemsCache)) saveHardware(itemsCache);
  } catch (e) {
    const offline = (e instanceof TypeError || !navigator.onLine) && offlineHardware();
    if (offline) {
      view.innerHTML = offline;
      document.getElementById('hw-retry').onclick = () => { familyUI.loading(view); render(); };
      document.getElementById('hw-forget').onclick = () => { try { localStorage.removeItem(HW_KEY); } catch { /* nothing to forget */ } familyUI.toast('Forgotten'); render(); };
      return;
    }
    familyUI.error(view, e, () => { familyUI.loading(view); render(); }, { title: "Couldn't load House" });
    return;
  }
  if (current !== name) { current = name; window.scrollTo(0, 0); }
  wireView();
  // HS2-1: #things/<id>, #projects/<id>, #pets/<id> and #decisions/<id> open that one over its tab (hub search, Today, a QR sticker on the appliance).
  // HS2-6: #done/<task id> (the Today row's link) opens that task's Done form (date, cost, notes) over the Today tab.
  if (tab === 'done' && /^\d+$/.test(arg || '')) {
    history.replaceState(null, '', '#today');
    get('api/tasks').then((ts) => { const t = ts.find((x) => x.id === Number(arg)); if (t) doneForm(t, () => { closeSheet(); render(); }); else toast("That task isn't here any more"); }).catch(() => toast("Couldn't open that task"));
  }
  const SHEETS = { things: itemSheet, projects: projectSheet, pets: petSheet, decisions: decisionSheet };
  if (SHEETS[name] && /^\d+$/.test(arg || '')) { history.replaceState(null, '', '#' + name); SHEETS[name](Number(arg)).catch(() => toast("That one isn't here any more")); }
}

// HS-1: "Start the clocks": one question per never-logged task, answered with a tap. The answer is saved as an ESTIMATE (never counted as a real
// completion) so each task gets an honest-enough due date; "Not sure, start today" starts the clock now. Skipped tasks stay "not started".
async function startClocks() {
  const s = await api('GET', 'api/summary');
  const todo = s.tasks.filter((t) => t.status === 'unstarted');
  if (!todo.length) { toast('Every task already has a clock'); return; }
  const CHOICES = [['This month', 15], ['A few months ago', 90], ['About a year ago', 365], ['Not sure: start today', 0]];
  let i = 0, started = 0;
  const next = () => (i < todo.length ? ask() : finish());
  function ask() {
    const t = todo[i];
    openSheet(`Start the clocks (${i + 1} of ${todo.length})`, `<h3 style="margin:0 0 4px">${esc(t.title)}</h3>
      <p class="muted" style="margin:0 0 12px">${esc(t.every)}. When was it last done?</p>
      <div class="actions" style="flex-direction:column;align-items:stretch;gap:8px">
        ${CHOICES.map(([label, days]) => `<button class="btn" data-days="${days}" style="min-height:48px">${label}</button>`).join('')}
        <button class="btn" data-skip style="min-height:48px">Skip for now</button></div>`);
    for (const b of $$('[data-days]', $('#sheet-body'))) b.onclick = async () => {
      try { await api('POST', `api/tasks/${t.id}/start-clock`, { days_ago: Number(b.dataset.days) }); started++; } catch (e) { toast(e.message || 'Could not save that', { tone: 'bad' }); }
      i++; next();
    };
    $('[data-skip]', $('#sheet-body')).onclick = () => { i++; next(); };
  }
  function finish() { closeSheet(); toast(started ? `Started ${started} clock${started === 1 ? '' : 's'}. Change any date from the task` : 'No clocks started'); render(); }
  ask();
}

function wireView() {
  const wid = Number((location.hash.split('/')[1] || '').replace(/\D/g, ''));
  if ($('#walk-print', view)) $('#walk-print', view).onclick = () => window.print();
  if ($('#walk-done', view)) $('#walk-done', view).onclick = async () => {
    await api('POST', `api/walks/${wid}/done`, {});
    toast('Walk done', async () => { await api('POST', `api/walks/${wid}/undo`, {}); render(); }); render();
  };
  if ($('#walk-undo', view)) $('#walk-undo', view).onclick = async () => { await api('POST', `api/walks/${wid}/undo`, {}); toast('Back to not done'); render(); };
  const sc = $('#startClocks', view);
  if (sc) sc.onclick = () => startClocks().catch((e) => toast(e.message || 'Could not load', { tone: 'bad' }));
  const st = $('#sweep-toggle', view);
  if (st) st.onclick = () => { sweep = !sweep; sweepSel.clear(); render(); };
  for (const c of $$('[data-pick]', view)) c.onchange = () => {
    const id = Number(c.dataset.pick);
    if (c.checked) sweepSel.add(id); else sweepSel.delete(id);
    const go = $('#sweep-go', view);
    if (go) { go.textContent = `Log ${sweepSel.size} done today`; go.disabled = !sweepSel.size; }
  };
  const sg = $('#sweep-go', view);
  if (sg) sg.onclick = async () => {
    const ids = [...sweepSel];
    sg.disabled = true;
    const made = [];
    try { for (const id of ids) made.push((await api('POST', `api/tasks/${id}/done`, {})).id); }
    catch (e) { familyUI.toast(`Logged ${made.length} of ${ids.length}: ${e.message || 'something failed'}`, { tone: 'bad' }); }
    sweepSel.clear(); sweep = false;
    if (made.length) toast(`Logged ${made.length} for today`, async () => { for (const m of made) await api('DELETE', `api/completions/${m}`); render(); });
    render();
  };
  for (const b of $$('[data-done]', view)) b.onclick = (e) => {
    e.stopPropagation();
    const id = b.dataset.done;
    // A never-done task needs a real date, so open the form instead of assuming today.
    if (b.textContent.trim() === 'Log') get('api/tasks').then((ts) => doneForm(ts.find((t) => t.id === Number(id)), () => closeSheet()));
    else quickDone(id);
  };
  for (const b of $$('[data-task]', view)) b.onclick = () => taskSheet(b.dataset.task);
  for (const b of $$('[data-item]', view)) b.onclick = () => itemSheet(b.dataset.item);
  for (const b of $$('[data-project]', view)) b.onclick = () => projectSheet(b.dataset.project);
  for (const b of $$('[data-room]', view)) b.onclick = () => roomSheet(b.dataset.room);
  for (const b of $$('[data-find-apply]', view)) b.onclick = async () => { await api('POST', `api/finds/${b.dataset.findApply}/apply`, {}); toast('Added to the item'); render(); };
  for (const b of $$('[data-pfind-apply]', view)) b.onclick = async () => { const id = b.dataset.pfindApply; await api('POST', `api/part-finds/${id}/apply`, {}); toast('Parts added', async () => { await api('POST', `api/part-finds/${id}/undo`, {}); render(); }); render(); };
  for (const b of $$('[data-pfind-dismiss]', view)) b.onclick = async () => { await api('POST', `api/part-finds/${b.dataset.pfindDismiss}/dismiss`, {}); toast('Dismissed'); render(); };
  wireRecalls(view, render);
  for (const b of $$('[data-find-dismiss]', view)) b.onclick = async () => { await api('POST', `api/finds/${b.dataset.findDismiss}/dismiss`, {}); toast('Dismissed'); render(); };
  const ol = $('#open-lifecycle', view); if (ol) ol.onclick = () => lifecycleSheet().catch((e) => toast(e.message || 'Could not load', { tone: 'bad' }));
  const ot = $('#open-trash', view); if (ot) ot.onclick = () => trashSheet().catch((e) => toast(e.message || 'Could not load', { tone: 'bad' }));
  const lp = $('#look-paper', view); if (lp) lp.onclick = async () => { await api('POST', 'api/finds/request', {}); toast('Queued: results show up here within about ten minutes'); render(); };
  const nr = $('#new-room', view); if (nr) nr.onclick = () => openForm('New room', [{ name: 'name', label: 'Room name', required: true }], {}, async (v) => {
    await api('POST', 'api/rooms', { ...v, sort: 500 }); toast('Room added'); closeSheet();
  });
  const q = $('#q', view);
  if (q) q.oninput = () => {
    const needle = q.value.toLowerCase();
    for (const li of $$('.list > li', view)) li.hidden = needle && !li.textContent.toLowerCase().includes(needle);
    for (const s of $$('[data-group]', view)) s.hidden = !$$('.list > li', s).some((li) => !li.hidden);
  };
  const nt = $('#new-task', view); if (nt) nt.onclick = () => taskForm(null, null);
  const tw = $('#tf-who', view); if (tw) { tw.value = taskWho; tw.onchange = () => { taskWho = tw.value; render(); }; }
  const ni = $('#new-item', view); if (ni) ni.onclick = async () => (await loadRooms(), openItemForm('New thing', { category: 'Appliance', qty: 1 }, async (v) => {
    const r = await api('POST', 'api/items', v); toast('Added'); itemSheet(r.id);
  }));
  const np = $('#new-project', view); if (np) np.onclick = () => projectForm(null, null);
  for (const b of $$('[data-pet]', view)) b.onclick = () => petSheet(b.dataset.pet);
  const npet = $('#new-pet', view); if (npet) npet.onclick = () => openForm('New pet', PET_FIELDS.filter((f) => f.name !== 'passed_on'), { species: 'Dog' }, async (v) => {
    const r = await api('POST', 'api/pets', v); toast('Added'); petSheet(r.id);
  });
  for (const b of $$('[data-decision]', view)) b.onclick = () => decisionSheet(b.dataset.decision);
  const nd = $('#new-decision', view); if (nd) nd.onclick = () => decisionForm(null, null);
  const nexp = $('#new-exp', view); if (nexp) nexp.onclick = () => openForm('Mark a change', EXP_FIELDS, { changed_on: todayIso() }, async (v) => {
    await api('POST', 'api/experiments', v); closeSheet(); toast('Marked: the verdict comes 28 days after the change');
  });
  for (const b of $$('[data-exp-add]', view)) b.onclick = async () => {
    const s = expSuggest.find((x) => x.source === b.dataset.expAdd); if (!s) return;
    b.disabled = true;
    try { await api('POST', 'api/experiments', { changed_on: s.changed_on, name: s.name, source: s.source }); toast('Added to experiments'); } finally { render(); }
  };
  for (const b of $$('[data-exp-skip]', view)) b.onclick = async () => {
    const src = b.dataset.expSkip;
    await api('POST', 'api/experiment-suggestions/skip', { source: src });
    toast('Not judged', async () => { await api('POST', 'api/experiment-suggestions/unskip', { source: src }); render(); }); render();
  };
  for (const b of $$('[data-away-no]', view)) b.onclick = async () => {
    const id = b.dataset.awayNo; b.disabled = true;
    await api('POST', `api/away/${id}/no`, {});
    toast('Not a trip', async () => { await api('POST', `api/away/${id}/undo`, {}); render(); }); render();
  };
  for (const b of $$('[data-away-yes]', view)) b.onclick = async () => {
    const id = b.dataset.awayYes, a = expAway.find((x) => String(x.id) === id); if (!a) return;
    const { trips } = await get(`api/away/${id}/trips`);
    const near = (trips.find((t) => t.near) || {}).id || '';
    const opts = [['', 'None of these: I will name it']].concat(trips.map((t) => [t.id, `${t.name} (${fmtDate(t.start_on)} to ${fmtDate(t.end_on)})${t.near ? ' - close to these days' : ''}`]));
    openForm('Which trip?', [{ name: 'trip_id', label: 'A trip in Trips', type: 'select', options: opts },
      { name: 'name', label: 'Or name it', placeholder: 'Christmas at the lake' }], { trip_id: near, name: '' }, async (v) => {
      const r = await api('POST', `api/away/${id}/answer`, { answer: 'yes', trip_id: v.trip_id || null, name: v.name });
      closeSheet(); toast(r.places && r.places.length ? `Counted as a House-alone trip; filled when for ${r.places.join(', ')}` : 'Counted as a House-alone trip'); render();
    });
  };
  for (const b of $$('[data-exp-guess]', view)) b.onclick = () => openForm('Your guess', [{ name: 'guess_kwh', label: 'kWh a day with nobody home', type: 'number' }], { guess_kwh: b.dataset.guess }, async (v) => {
    await api('PUT', `api/experiments/${b.dataset.expGuess}/guess`, v); closeSheet(); toast('Guess saved'); render();
  });
  for (const b of $$('[data-exp-del]', view)) b.onclick = async () => {
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again'; return; }
    await api('DELETE', `api/experiments/${b.dataset.expDel}`); toast('Removed'); render();
  };
  for (const [id, key] of [['pf-sort', 'sort'], ['pf-status', 'status'], ['pf-method', 'method']]) {
    const s = $('#' + id, view);
    if (s) s.onchange = () => { projFilter = { ...projFilter, [key]: s.value }; render(); };
  }
}

window.addEventListener('hashchange', render);
render();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
