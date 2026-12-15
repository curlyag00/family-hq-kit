// {{NAME}} front end. Plain JS, relative URLs only ("api/items", never "/api/items"): the hub serves this app under /{{KEY}}/.
// Loading, empty and error states come from the shared familyUI (C:\Apps\shared\ui.js); a failed LOAD is shown in the view
// with a Try again button, a failed SAVE is a toast.
const listEl = document.getElementById("list");
const esc = (s) => familyUI.esc(s);

async function api(path, opts) {
  const r = await fetch(path, { credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function render(items) {
  if (!items.length) { familyUI.empty(listEl, "Nothing here yet. <b>Add the first one</b> above."); return; }
  listEl.innerHTML = `<div class="card flush"><ul class="list">${items.map((i) =>
    `<li class="row"><div class="grow"><div class="title">${esc(i.text)}</div>
       <div class="sub">${esc(i.added_by || "")} ${esc((i.created_at || "").slice(0, 10))}</div></div>
       <button type="button" class="btn small" data-del="${i.id}">Remove</button></li>`).join("")}</ul></div>`;
  listEl.querySelectorAll("[data-del]").forEach((b) => familyUI.twoTap(b, () => remove(b.dataset.del), { armedLabel: "Tap again" }));
}

const load = () => familyUI.load(listEl, () => api("api/items"), render, { title: "Couldn't load the list" });

async function remove(id) {
  try { await api(`api/items/${id}`, { method: "DELETE" }); familyUI.toast("Removed"); load(); }
  catch (e) { familyUI.toast(`Couldn't remove it: ${e.message}`); }
}

document.getElementById("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("addText");
  const text = input.value.trim();
  if (!text) return;
  try { await api("api/items", { method: "POST", body: JSON.stringify({ text }) }); input.value = ""; load(); }
  catch (err) { familyUI.toast(`Couldn't save: ${err.message}`); }
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
load();
