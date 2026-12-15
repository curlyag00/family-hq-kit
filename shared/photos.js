/*
 * photos.js - BB-2 Photos everywhere (2026-12-03): the one phone photo picker for every app. Needs _shared/upload.js loaded first.
 *   <script src="_shared/upload.js" defer></script><script src="_shared/photos.js" defer></script>
 *
 *   el.appendChild(familyPhotos.picker({ onFiles: (files) => ... }))   two buttons: "Take a photo" (camera) and "Choose photos" (library)
 *   await familyPhotos.upload(files, { url: (f) => `api/x?trip_id=7&filename=${encodeURIComponent(f.name)}` })   -> { sent, failed }
 *   el.appendChild(familyPhotos.strip(list, { src: (p) => `api/x/${p.id}`, onDelete: async (p) => ... }))   thumbnails, tap = full size
 *
 * Every photo is shrunk in the browser to at most 2000 px on the long side (JPEG, quality 0.85) before it leaves the phone, so a 12 MP
 * iPhone photo (Safari hands HEIC over as JPEG through the picker) or a big PNG screenshot uploads fast and under the server's 8 MB.
 * Photos only: a PDF or anything else is refused here with a plain message (the server checks again, family-core/uploads.js IMAGES).
 * Amazon Photos has no usable API: save a photo to the phone first, or share it to the Family HQ app on Android.
 */
(function () {
  "use strict";
  var MAX_DIM = 2000, QUALITY = 0.85;

  function css() {
    if (document.getElementById("family-photos-css")) return;
    var s = document.createElement("style");
    s.id = "family-photos-css";
    s.textContent = ".photo-picker{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}" +
      ".photo-picker label{display:inline-flex;align-items:center;gap:6px;min-height:44px;cursor:pointer}" +
      ".photo-picker input{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}" +
      ".photo-strip{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:6px;margin:8px 0}" +
      ".photo-strip figure{position:relative;margin:0;aspect-ratio:1;border-radius:8px;overflow:hidden;background:var(--surface-2,#eee)}" +
      ".photo-strip img{width:100%;height:100%;object-fit:cover;display:block}" +
      ".photo-strip a{display:block;width:100%;height:100%}" +
      ".photo-strip .photo-del{position:absolute;top:4px;right:4px;min-width:44px;min-height:44px;border:0;border-radius:22px;" +
      "background:rgba(0,0,0,.55);color:#fff;font:inherit;font-size:13px;cursor:pointer}" +
      ".photo-strip .photo-del.armed{background:var(--bad,#c0392b)}";
    document.head.appendChild(s);
  }

  function isPhoto(f) {
    return /^image\//.test(f.type || "") || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.name || "");
  }

  // opts: onFiles(files[]), multiple (default true), takeLabel, chooseLabel
  function picker(opts) {
    css();
    opts = opts || {};
    var wrap = document.createElement("div");
    wrap.className = "photo-picker";
    function button(text, cls, capture, multiple) {
      var l = document.createElement("label");
      l.className = "btn " + cls;
      var i = document.createElement("input");
      i.type = "file";
      i.accept = "image/*";
      if (capture) i.setAttribute("capture", "environment");
      if (multiple) i.multiple = true;
      i.addEventListener("change", function () {
        var files = Array.prototype.slice.call(i.files || []);
        i.value = "";
        if (files.length && opts.onFiles) opts.onFiles(files);
      });
      l.appendChild(document.createTextNode(text));
      l.appendChild(i);
      return l;
    }
    wrap.appendChild(button(opts.takeLabel || "Take a photo", "photo-take", true, false));
    wrap.appendChild(button(opts.chooseLabel || "Choose photos", "photo-choose", false, opts.multiple !== false));
    return wrap;
  }

  function say(msg) {
    if (window.familyUI && window.familyUI.toast) window.familyUI.toast(msg, { tone: "bad", ms: 5000 });
  }

  // Shrink and send. Non-photos are dropped here with a message; the rest go through familyUpload.send.
  async function upload(files, opts) {
    var list = Array.prototype.slice.call(files || []);
    var ok = list.filter(isPhoto), skipped = list.length - ok.length;
    if (skipped) say(skipped === 1 ? "That isn't a photo." : skipped + " of those aren't photos.");
    var r = ok.length ? await window.familyUpload.send(ok, Object.assign({ maxDim: MAX_DIM, quality: QUALITY }, opts)) : { sent: 0, failed: 0 };
    return { sent: r.sent, failed: r.failed + skipped };
  }

  // list: [{ id, filename }]; opts.src(p) -> image URL; opts.onDelete(p) (optional: no delete buttons without it). Delete is two taps.
  function strip(list, opts) {
    css();
    var g = document.createElement("div");
    g.className = "photo-strip";
    (list || []).forEach(function (p) {
      var f = document.createElement("figure");
      var a = document.createElement("a");
      a.href = opts.src(p);
      a.target = "_blank";
      a.rel = "noopener";
      var img = document.createElement("img");
      img.src = opts.src(p);
      img.alt = p.filename || "Photo";
      img.loading = "lazy";
      a.appendChild(img);
      f.appendChild(a);
      if (opts.onDelete) {
        var d = document.createElement("button");
        d.type = "button";
        d.className = "photo-del";
        d.textContent = "✕";
        d.setAttribute("aria-label", "Delete photo");
        d.addEventListener("click", function () {
          if (!d.classList.contains("armed")) { d.classList.add("armed"); d.textContent = "Sure?"; return; }
          d.disabled = true;
          Promise.resolve(opts.onDelete(p)).catch(function (e) { d.disabled = false; say("Couldn't delete it: " + (e && e.message || e)); });
        });
        f.appendChild(d);
      }
      g.appendChild(f);
    });
    return g;
  }

  window.familyPhotos = { picker: picker, upload: upload, strip: strip, isPhoto: isPhoto, MAX_DIM: MAX_DIM };
})();
