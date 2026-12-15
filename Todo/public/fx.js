// fx.js - the satisfying part of checking something off: a soft two-note blip (Web Audio, nothing to download) and a short Android buzz.
// window.todoFx.play("done" | "undo" | "add" | "tap"); the sound/vibration switches are remembered on this phone.
(function () {
  const KEY = "todo.fx";
  let opts = { sound: true, vibrate: true };
  try { Object.assign(opts, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { /* private mode */ }
  let ctx = null;

  function audio() {
    if (!opts.sound) return null;
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === "suspended") ctx.resume();
      return ctx;
    } catch { return null; }
  }
  function tone(freq, start, dur, type = "sine", gain = 0.07) {
    const a = audio(); if (!a) return;
    const o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.value = freq;
    const t0 = a.currentTime + start;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(a.destination);
    o.start(t0); o.stop(t0 + dur + 0.02);
  }
  const buzz = (p) => { if (opts.vibrate && navigator.vibrate) try { navigator.vibrate(p); } catch { /* not allowed */ } };

  const sounds = {
    done: () => { tone(660, 0, 0.14, "triangle"); tone(990, 0.07, 0.2, "triangle"); buzz(14); },
    undo: () => { tone(500, 0, 0.12, "sine", 0.05); buzz(8); },
    add: () => { tone(740, 0, 0.1, "triangle", 0.05); buzz(8); },
    tap: () => buzz(6),
  };
  window.todoFx = {
    opts,
    set(k, v) { opts[k] = v; try { localStorage.setItem(KEY, JSON.stringify(opts)); } catch { /* ignore */ } },
    play(n) { try { sounds[n] && sounds[n](); } catch { /* audio blocked */ } },
    // A short confetti burst for finishing the last task of the day (TD-4). Pure CSS; nothing at all when the device asks for reduced motion.
    confetti() {
      try {
        if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        const host = document.createElement("div"); host.className = "confetti"; host.setAttribute("aria-hidden", "true");
        const colors = ["#e8a33d", "#4aa3a2", "#d9534f", "#5b8def", "#7bc47f"];
        for (let i = 0; i < 28; i++) {
          const p = document.createElement("i");
          p.style.setProperty("--x", (Math.random() * 100).toFixed(1) + "%");
          p.style.setProperty("--dx", (Math.random() * 160 - 80).toFixed(0) + "px");
          p.style.setProperty("--r", (Math.random() * 720 - 360).toFixed(0) + "deg");
          p.style.setProperty("--d", (0.9 + Math.random() * 0.7).toFixed(2) + "s");
          p.style.background = colors[i % colors.length];
          host.appendChild(p);
        }
        document.body.appendChild(host);
        setTimeout(() => host.remove(), 1900);
      } catch { /* no DOM effects available */ }
    },
  };
})();
