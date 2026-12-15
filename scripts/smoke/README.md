# Smoke test (cross-app)

`node scripts/smoke/run.js [--only house,trips] [--no-install] [--keep] [--verbose] [--browser]`

Boots every Node family app on temp data, then the **real, unmodified hub** pointed at those copies (`preload.js` rewrites the ports in memory), and checks what the
per-app unit tests cannot, because it needs the pieces together:

| Area | What it checks |
|---|---|
| registry | every hub app is started here or listed in `SKIP` with a reason (a new app cannot be forgotten: `test/lib.test.js` fails) |
| boot | each app starts and answers `/healthz` |
| access | Alex / Sam / a kid each get the right 200 or 403 for every app, through the hub |
| home | every tile reads its summary (a tile asking for a path that is not there shows "Not responding"), Today reaches every app, the hub's own pages answer |
| assistant | every `agent.json` validates with no tool dropped, and every parameterless read tool answers through the hub |
| origin | browser buttons behind the hub: same-site works, a foreign origin is refused (the hub rewrites `Host`, which broke House's check on 2026-10-24) |
| grammymsg | the family door: only `/family/` is reachable, a message goes end to end and shows in Alex's admin |
| runner | the AssistantRunner doors refuse a caller without the token, even through the hub |
| search | every opted-in app's `/api/search` answers (a wrong column is a 500; `%` and `_` are literal) and the hub merges it for the right viewers |
| tiles | Arrange apps: saved per person, limited to apps they may see, a foreign page cannot save, and a hidden app is still reachable |
| leaks | no `.env`, source, migration or database file is served under any app prefix |
| faceoff | Games Face-off on two phones (2026-12-01): two WebSocket clients through the real hub host and join a game, a socket with no sign-in (401) or from another site (403) is refused, a third phone is refused, a tap on one phone reaches the other, Leave ends it. **`--browser`** adds two headless Chrome phones (`faceoff-browser.js`, DevTools protocol, no npm packages; Chrome or Edge, or env `CHROME`) that host / join with the code on screen and play a whole tic-tac-toe match with real taps through the hub; screenshots in `_scratch\faceoff2\`. Not part of the nightly run (Chrome at 03:40 with little free memory is not worth a red row); run it by hand after touching Face-off, the hub proxy or `nav.js`. |
| visitor | a request with **no sign-in at all** (the house-network path during an outage, audit M12): every parameterless read tool in each app's `agent.json` answers 401 / 403 (or `{allowed:false}`), except the apps in `lib.VISITOR_OPEN` (House, Family Tree, Recipes, Aquarium) and the single tools in `lib.VISITOR_TOOLS` (To-do / Chores tile counts, checked to be counts only; the Games board). The hub's push / event doors refuse; a visitor's Today carries only those apps' items plus the family calendar (`VISITOR_TODAY`); inbox, media and health give nothing. **Adding to those lists is the conscious decision**: a new app that answers a visitor fails here. |

**Python apps (2026-12-11):** Picks and Ledger run from their own `.venv` on temp data (see above). The Picks sports (`Picks-Sports\.venv`) are covered by ONE real sport, NFL, started by `scripts/smoke/sports.py` through the real `Runner` (not `serve.py`: no control port, no token file, no restart push) on a shifted free port with its scheduler off; Picks is pointed at it, and the `sports` area checks its own `api/health` and page, the path through Picks and the hub (Alex allowed, Sam and a kid refused), and that nothing under `NFL-Picks/data` changed. **A sport's data folder is fixed inside its own folder (no env override), so this one sport reads its live data read-only**; temp data for the sports would mean a data-dir setting in six apps. `--only picks` (or `--only sports`) runs it; no `Picks-Sports\.venv` = not started. A broken sport (an import error) fails the boot check (checked 2026-12-11, reverted). Whole run about 49 s (428 checks); `--only picks` about 11 s.

**Adding an app:** add it to `APPS` in `lib.js` (how to start it on temp data: its data-folder env var). **Skipped here:** Recomp (Picks and Ledger run from their own `.venv` since OPS2-11, 2026-11-12; with no `.venv` they are simply not started); the hub's
access rules for them are still checked (a kid gets 403).

It writes only temp folders and listens on random loopback ports, so it is safe on the HQ PC too, but it is meant for a cloud session before the hand-off.
First run installs each app's modules with `npm ci` (a minute or two). Proven on 2026-10-24 by putting back the two bugs it was written for: it failed on both.

**Nightly (OPS-12, 2026-11-04):** `scripts\smoke\nightly.ps1` runs it with `--no-install` against the code on disk and writes `Hub\data\smoke.json`; task `SmokeTest` (S4U as Alex, daily 03:40) is registered by `setup-smoke-task.ps1` (elevated). Tech row "Cross-app smoke test (nightly)". It uses its own temp `people.json` (Alex, Sam, `kid@example.com`), so the live one is never read for the viewers.

**It must never push to a real phone (2026-11-04):** the apps it boots inherit `HUB_PUSH=off`, `PUSH_ENABLED=false`, a dead `HUB_URL` and a missing token file. Before this, Grammy's smoke instance (no check-in on its temp database, past 10:00) sent Alex the real "NOT checked in today" push on every run (five times on 2026-11-04). A new app that pushes must honour one of those switches.

## Nightly unit tests (`units.js`, audit M4, 2026-11-12)

`node scripts\smoke\units.js` runs every app's own `npm test` (every top-level folder whose `package.json` has a `test` script), plus
`access\`, `scripts\deploy`, `scripts\new-app` and `scripts\smoke`, one at a time, `HUB_PUSH=off`, 180 s each (a timeout kills the whole
process tree). A folder with dependencies but no `node_modules` is skipped, never installed. Writes `Hub\data\unit-tests.json`
(`{ at, ok, seconds, apps:[{app, ok, pass, fail, seconds, detail?}], skipped, failed }`) for the Tech row (M3). `nightly.ps1` calls it
after the smoke test; its result does not change the task's exit code. `--only Hub,access` runs a few. First run (2026-11-12): 29 suites,
86 s; it found three tests that had gone stale with the calendar (Ride's countdown, Games' Strands runway) or with the runner's
`HUB_PUSH=off` (access hubpush), all fixed that day.

## Staging: `--serve` (OPS2-10, 2026-11-12)

`node scripts/smoke/run.js --serve [--port 8899] [--only house,todo]` boots the same temp-data copies behind the real hub, SKIPS the checks and leaves the hub on `http://127.0.0.1:<port>/` (loopback only; you are Alex through `HUB_DEV_PRIVATE`; pushes off; no live service, database or port is touched). Click through a branch's design-system, nav or hub change there before deploying it. Ctrl-C (or killing the process) stops everything and deletes the temp data.

## Phone-screen check: `phonecheck.js` (2026-12-11)

`node scripts/smoke/phonecheck.js [--only house,trips] [--pages 4] [--hub http://127.0.0.1:8899] [--keep-shots dir]` boots the `--serve` copies (or uses a staging hub already running), opens each app's start page and up to three of its own links in headless Chrome at **390x760 light** and **360x640 dark**, and checks sideways scroll, things cut off at the edge, anything still under the bottom bar after scrolling to the end, tap targets under 40 px (links inside a sentence exempt), text contrast (axe-core's `color-contrast` when `axe-core` resolves or `AXE_CORE` points at `axe.min.js`, else the same WCAG 2 sums built in), console errors, page weight (over 1.5 MB) and load time (over 3 s). It writes `docs\PHONECHECK.md`, apps worst first, and keeps each app's score in the report so the next run shows before / after. Chrome or Edge as for `--browser` (env `CHROME`); without one it stops before booting anything (exit 2). Findings never fail the run. Not checked: Dashboard (kiosk), the TV party pages (`/party/`, `tv`, `pair.html`; Chrome 56). Tests: `test\phonecheck.test.js` (no browser needed).
