/*
 * faceoff-browser.js - the smoke test's two-phone check (node scripts/smoke/run.js --browser; 2026-12-01, Face-off step 2).
 * Two headless Chrome "phones" (360x640, touch, separate browser contexts, signed in as Alex and as the kid through the email header) open
 * Face-off through the REAL hub: Alex hosts tic-tac-toe, the kid joins with the code Alex's screen shows, both tap ready with real touch
 * events, then they play a whole match (first to 3) with real taps on their own screens: each move must appear on the other phone.
 * Screenshots in outDir. Uses only Node 22's global WebSocket for the DevTools protocol (no npm packages). Chrome is always closed.
 *
 *   run({ hubPort, outDir, viewers: { alex, kid }, chrome? }) -> { ok, checks: [{ name, ok, detail }] }
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const { spawn } = require("child_process");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROMES = [process.env.CHROME, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].filter(Boolean);
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });

async function run({ hubPort, outDir, viewers, chrome }) {
  const exe = chrome || CHROMES.find((c) => fs.existsSync(c));
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: !!ok, detail });
  if (!exe) { check("Chrome is installed (for the two-phone browser check)", false, "set CHROME"); return { ok: false, checks }; }
  fs.mkdirSync(outDir, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-faceoff-chrome-"));
  const port = await freePort();
  const proc = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--headless=new", "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  let ws;
  try {
    let wsUrl;
    for (let i = 0; i < 80 && !wsUrl; i++) { await sleep(250); try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; } catch { /* not up yet */ } }
    if (!wsUrl) throw new Error("Chrome did not start");
    ws = new WebSocket(wsUrl);
    await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", () => j(new Error("CDP socket")), { once: true }); });
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); } });
    const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

    async function phone(email) {
      const { browserContextId } = await send("Target.createBrowserContext");
      const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId: s } = await send("Target.attachToTarget", { targetId, flatten: true });
      const errors = [];
      ws.addEventListener("message", (ev) => { const m = JSON.parse(ev.data); if (m.sessionId === s && m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception ? m.params.exceptionDetails.exception.description : m.params.exceptionDetails.text); });
      await send("Runtime.enable", {}, s);
      await send("Page.enable", {}, s);
      await send("Network.enable", {}, s);
      await send("Network.setExtraHTTPHeaders", { headers: { "Cf-Access-Authenticated-User-Email": email } }, s);
      await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 640, deviceScaleFactor: 2, mobile: true }, s);
      await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, s);
      const evalJs = async (js) => { const r = await send("Runtime.evaluate", { expression: js, returnByValue: true, awaitPromise: true }, s); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
      return {
        errors,
        go: (url) => send("Page.navigate", { url }, s),
        eval: evalJs,
        net: () => evalJs("window.FaceOff && window.FaceOff._test.net() && JSON.parse(JSON.stringify(window.FaceOff._test.net()))"),
        point: (kind, a) => evalJs(`window.FaceOff._test.netPoint(${JSON.stringify(kind)}, ${JSON.stringify(a)})`),
        tap: async (pt) => { await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] }, s); await sleep(30); await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, s); },
        shot: async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }, s); fs.writeFileSync(path.join(outDir, name), Buffer.from(r.data, "base64")); },
      };
    }
    const until = async (fn, ms = 10000) => { const t0 = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(60); } };
    const hub = `http://127.0.0.1:${hubPort}`;
    const blue = await phone(viewers.alex), red = await phone(viewers.kid);

    await blue.go(`${hub}/games/#faceoff-net=tictactoe`);
    const hosted = await until(async () => { const n = await blue.net(); return n && n.code && n.status === "ok" ? n : null; }, 15000);
    check("browser: Alex's phone hosts tic-tac-toe through the hub and shows a code", hosted, JSON.stringify(await blue.net().catch((e) => e.message)) + " " + blue.errors.join(" | "));
    if (!hosted) return { ok: false, checks };
    await sleep(400);
    await blue.shot("blue-waiting.png");
    const inviteShown = await blue.eval("!document.getElementById('foInvite').hidden");
    check("browser: the waiting screen offers an invite", inviteShown);

    await red.go(`${hub}/games/#faceoff-join=${hosted.code}`);
    const joined = await until(async () => { const n = await red.net(); return n && n.side === 1 && n.phase === "ready" ? n : null; }, 15000);
    check("browser: the kid's phone joins with the code (Red)", joined, JSON.stringify(await red.net().catch((e) => e.message)) + " " + red.errors.join(" | "));
    if (!joined) return { ok: false, checks };
    await sleep(300);
    await red.shot("red-ready.png");
    const mid = { x: 180, y: 480 };   // the bottom half of each screen: this phone's own side
    await blue.tap(mid); await red.tap(mid);
    const playing = await until(async () => { const [a, b] = [await blue.net(), await red.net()]; return a.phase === "play" && b.phase === "play"; }, 8000);
    check("browser: both tap ready and the match starts on both phones", playing);
    if (!playing) return { ok: false, checks };

    // each side takes the first free square from its own list; the side that moves first in a round wins it (round 1 Blue, then Red, ...)
    const PREF = [[0, 1, 2, 6, 7, 8, 3, 4, 5], [3, 4, 5, 6, 7, 8, 0, 1, 2]];
    let moves = 0, mirrored = 0, shots = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
      const a = await blue.net();
      if (a.phase === "end") break;
      if (a.phase !== "play" || !a.cur || !a.cur.g) { await sleep(80); continue; }
      const g = a.cur.g, side = g.turn, ph = side === 0 ? blue : red, other = side === 0 ? red : blue;
      const cell = PREF[side].find((i) => g.b[i] === -1);
      if (cell === undefined) { await sleep(80); continue; }
      await ph.tap(await ph.point("cell", cell));
      moves++;
      const seen = await until(async () => { const n = await other.net(); return n.cur && n.cur.g && n.cur.g.b[cell] === side; }, 3000);
      if (seen) mirrored++;
      if (shots++ === 3) { await blue.shot("blue-play.png"); await red.shot("red-play.png"); }
      await sleep(60);
    }
    const [endB, endR] = [await blue.net(), await red.net()];
    check("browser: every move made on one phone shows on the other", moves >= 9 && mirrored === moves, `${mirrored} of ${moves}`);
    check("browser: the match ends (first to 3) and both phones agree", endB.phase === "end" && endR.phase === "end" && endB.cur.match.winner === endR.cur.match.winner && Math.max(...endB.cur.match.score) === 3, JSON.stringify(endB.cur && endB.cur.match));
    await sleep(300);
    await blue.shot("blue-end.png"); await red.shot("red-end.png");
    check("browser: no script errors on either phone", !blue.errors.length && !red.errors.length, [...blue.errors, ...red.errors].join(" | "));
    return { ok: checks.every((c) => c.ok), checks };
  } finally {
    // Browser.close ends every Chrome process; killing only the launcher left the renderers running on Windows (found 2026-12-01)
    try { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ id: 999999, method: "Browser.close" })); await sleep(800); } } catch { /* gone */ }
    try { ws && ws.close(); } catch { /* gone */ }
    if (process.platform === "win32") { try { require("child_process").spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ } }
    else proc.kill();
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold a file for a moment */ }
  }
}

module.exports = { run };
