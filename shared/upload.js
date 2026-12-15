/*
 * upload.js - INT-7, browser side: attach photos and PDFs to anything, written once. No dependencies.
 *   <script src="_shared/upload.js" defer></script>
 *
 *   familyUpload.send(files, { url: (f) => `api/files?service_id=${id}&filename=${encodeURIComponent(f.name)}` })   -> { sent, failed }
 *   familyUpload.prepImage(file)    -> a JPEG Blob at most 1600 px on the long side (or the original when that is not smaller / not an image)
 *
 * Extracted from Vehicles' receipts. A photo is shrunk to 1600 px JPEG (quality 0.82) before it leaves the phone; HEIC and anything the browser
 * cannot decode is sent as it is; a file over the cap is refused before the upload with a plain message; each failure is toasted through
 * familyUI.toast when shared/ui.js is loaded. The server (family-core/uploads.js) checks again: this is for speed and kindness, not security.
 */
(function () {
  "use strict";
  var MAX_DIM = 1600, QUALITY = 0.82, MAX_BYTES = 8 * 1024 * 1024;

  function isImage(file) {
    return /^image\/(jpeg|png|webp)$/.test(file.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || "");
  }

  async function prepImage(file, opts) {
    var max = (opts && opts.maxDim) || MAX_DIM;
    if (!isImage(file)) return file;
    try {
      var bmp = await createImageBitmap(file);
      var scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
      var c = document.createElement("canvas");
      c.width = Math.round(bmp.width * scale);
      c.height = Math.round(bmp.height * scale);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      var blob = await new Promise(function (res) { c.toBlob(res, "image/jpeg", (opts && opts.quality) || QUALITY); });
      // A photo that had to be scaled down is always sent scaled (BB-2: a big PNG can come out larger as a JPEG, but never over the size);
      // one already small enough is re-encoded only when that saves bytes.
      return blob && (scale < 1 || blob.size < file.size) ? blob : file;
    } catch (e) { return file; }
  }

  function say(msg, bad) {
    if (window.familyUI && window.familyUI.toast) window.familyUI.toast(msg, bad ? { tone: "bad", ms: 5000 } : undefined);
  }

  // files: FileList or array. opts.url(file) -> the POST url (metadata in the query string); opts.maxBytes; opts.onProgress(done, total).
  async function send(files, opts) {
    var list = Array.prototype.slice.call(files || []);
    var cap = (opts && opts.maxBytes) || MAX_BYTES, sent = 0, failed = 0;
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      try {
        var body = await prepImage(f, opts);
        if (body.size > cap) throw new Error("that file is over " + Math.round(cap / 1048576) + " MB");
        var type = body.type || f.type;
        var r = await fetch(opts.url(f), { method: "POST", headers: { "Content-Type": type }, body: body, credentials: "same-origin" });
        if (!r.ok) { var j = await r.json().catch(function () { return {}; }); throw new Error(j.error || r.status); }
        sent++;
      } catch (e) { failed++; say("Couldn't attach " + (f.name || "file") + ": " + e.message, true); }
      if (opts && opts.onProgress) opts.onProgress(i + 1, list.length);
    }
    return { sent: sent, failed: failed };
  }

  window.familyUpload = { send: send, prepImage: prepImage, isImage: isImage, MAX_DIM: MAX_DIM, MAX_BYTES: MAX_BYTES };
})();
