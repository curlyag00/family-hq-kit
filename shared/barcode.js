// barcode.js - read a UPC / EAN barcode with the phone's camera (2026-11-28). SHARED: Recipes (kitchen) and Games (board game shelf) load it from _shared/.
// Uses the browser's own BarcodeDetector (Chrome and Edge on Android,
// Chrome on a Mac); nothing is downloaded and no picture leaves the phone, only the number it reads goes to the server.
// Three ways, best first: a live camera view (getUserMedia), a photo of the barcode (the Family HQ app's file picker opens the camera; its web
// view does not hand out a live camera), and typing the number printed under the bars (always works, iPhone included).
(function () {
  const FORMATS = ["upc_a", "upc_e", "ean_13", "ean_8"];
  let detector = null, stream = null, timer = null, run = 0;   // run: bumped by stop(), so a camera that answers after the sheet closed is switched off
  const hasDetector = () => typeof window.BarcodeDetector === "function";
  async function getDetector() {
    if (detector) return detector;
    if (!hasDetector()) return null;
    let fmts = FORMATS;
    try { const ok = await BarcodeDetector.getSupportedFormats(); fmts = FORMATS.filter((f) => ok.includes(f)); } catch { /* use all */ }
    if (!fmts.length) return null;
    detector = new BarcodeDetector({ formats: fmts });
    return detector;
  }
  // The first result that is a plain 8-14 digit number (a QR code or a store label is ignored).
  const pick = (found) => { for (const b of found || []) { const v = String(b.rawValue || "").replace(/\D/g, ""); if (v.length >= 8 && v.length <= 14) return v; } return null; };
  const canLive = () => hasDetector() && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  // Scan & Go counting (2026-11-28): a barcode counts when it comes INTO view. Holding a can in front of the camera counts once; take it away
  // (not seen for GONE_MS) and scan it again (the second can) and it counts again. Pure, so it can be tested: seen(code, now) -> true when it counts.
  const GONE_MS = 1200;
  function counter(goneMs = GONE_MS) {
    const last = new Map();
    return (code, now) => { const t = last.get(code); last.set(code, now); return t === undefined || now - t > goneMs; };
  }
  // Start the camera in <video>; onCode(number) is called each time a barcode comes into view (see counter). -> true, or throws
  async function start(video, onCode) {
    const d = await getDetector();
    if (!d) throw new Error("This browser can't read barcodes. Type the number instead.");
    stop();
    const mine = run;
    const got = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } }, audio: false });
    if (mine !== run) { got.getTracks().forEach((t) => t.stop()); return false; }
    stream = got;
    video.srcObject = stream;
    video.setAttribute("playsinline", "");
    video.muted = true;
    await video.play();
    if (mine !== run) return false;
    const counts = counter();
    let busy = false;
    timer = setInterval(async () => {
      if (busy || video.readyState < 2) return;
      busy = true;
      try {
        const v = pick(await d.detect(video));
        if (v && counts(v, Date.now())) onCode(v);
      } catch { /* a frame it could not read */ }
      busy = false;
    }, 150);
    return true;
  }
  // The phone's flashlight, where the camera offers it (most Android back cameras do).
  const track = () => (stream ? stream.getVideoTracks()[0] : null);
  const hasTorch = () => { try { const t = track(); return !!(t && t.getCapabilities && t.getCapabilities().torch); } catch { return false; } };
  async function torch(on) { const t = track(); if (t) await t.applyConstraints({ advanced: [{ torch: !!on }] }); }
  function stop() {
    run++;
    clearInterval(timer); timer = null;
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  }
  // A photo (File from <input type=file>) -> the number, or null
  async function fromPhoto(file) {
    const d = await getDetector();
    if (!d) throw new Error("This browser can't read barcodes. Type the number instead.");
    const img = await createImageBitmap(file);
    try { return pick(await d.detect(img)); } finally { if (img.close) img.close(); }
  }
  function beep() {
    try { if (navigator.vibrate) navigator.vibrate(60); } catch { /* none */ }
    try {
      const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
      const ctx = beep.ctx || (beep.ctx = new C()), o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 1400; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.08);
    } catch { /* no sound */ }
  }
  // One more of something already in the kitchen: "15 oz" -> "2 × 15 oz", "2 × 15 oz" -> "3 × 15 oz", "3" -> "4", nothing -> "2" (or "2 × <size>").
  // And the reverse, for undoing one scan: "3 × 15 oz" -> "2 × 15 oz", "2 × 15 oz" -> "15 oz", "2" -> null.
  function bumpQty(qty, size) {
    const q = String(qty || "").trim(), m = /^(\d+)\s*[×x]\s*(.+)$/.exec(q);
    if (m) return `${Number(m[1]) + 1} × ${m[2]}`;
    if (/^\d+$/.test(q)) return String(Number(q) + 1);
    if (q) return `2 × ${q}`;
    return size ? `2 × ${size}` : "2";
  }
  function dropQty(qty) {
    const q = String(qty || "").trim(), m = /^(\d+)\s*[×x]\s*(.+)$/.exec(q);
    if (m) return Number(m[1]) > 2 ? `${Number(m[1]) - 1} × ${m[2]}` : m[2];
    if (/^\d+$/.test(q)) return Number(q) > 2 ? String(Number(q) - 1) : null;
    return q || null;
  }
  const api = { canLive, hasDetector, start, stop, fromPhoto, beep, pick, counter, hasTorch, torch, bumpQty, dropQty };
  if (typeof window !== "undefined") window.recipeBarcode = api;
  if (typeof module !== "undefined") module.exports = api;              // so a Node test can load the pure parts
})();
