# new-app: scaffold a family app that meets the standard from the first minute

Roadmap B.1 phase 4, built 2026-10-19. Run `C:\Apps\scripts\new-app.ps1` from an **elevated** PowerShell:

```powershell
C:\Apps\scripts\new-app.ps1 -Name "Garden Log" -Port 8813 -Accent grass -Blurb "Plant care and watering." -Push
```

`-Accent` is one of `ice ball orange red purple pink mint fuchsia sky grass gold copper rose`. `-Icon` is the top-bar emoji
(default a puzzle piece). `-Push` pushes the new commit to `your-github-name/parker-apps`. `-SkipRegister` skips the shared-file
edits and the hub restart; `-NoInstall` writes and tests the app but installs no service.

## What it does (stops at the first problem)

1. **Checks the inputs** (`generate.js --dry`), writing nothing. Name, port (also free on this machine and unused by another
   family app), blurb and accent are validated before they can reach a template, because the same words land in HTML, JSON,
   JavaScript, PowerShell and package.json: no quotes, backticks, dollar signs, braces or angle brackets get through.
2. **Writes the app** from `templates\` into `C:\Apps\<Service>`: Express + better-sqlite3, migrations at startup, the shared
   look (`_shared/`, `data-app` accent, `familyUI` states), `/healthz`, `/api/summary` (the hub tile), `/api/today` (empty feed),
   `/api/agent` (assistant tools), a nightly consistent database snapshot, a network-first service worker, icons in the accent
   colour, 7 tests, `deploy\install-service.ps1` + `deploy.ps1`, a `CLAUDE.md`, and a `.scaffold.json` marker.
   **Since 2026-12-08 (CR-15) `deploy.ps1` runs the tests through `scripts\deploy\app-tests.ps1`:** a failure prints each failing test's name,
   file:line and error (the reporter `scripts\deploy\test-report.js`, added through NODE_OPTIONS), plus the five slowest test files; the full
   output goes to `logs\deploy-test.log`. Games uses it too.
   **Since 2026-11-05 (INT-1) the scaffold starts on `C:\Apps\family-core`:** `src\db.js`, `backup.js` and `time.js` are 3-line wrappers, `/sw.js` is
   GENERATED (cache name = hash of `public\`, never caches `/api/`; there is no `public\sw.js` to bump), static files come from `family-core/static.js`
   `mount()`, and `test\helpers.js` wraps `family-core/testkit.js`. The service accounts already have the `family-core` read grant. An app with a gate
   between `/_shared` and `public\` (adults-only, like Binder) must replace `mount()` with its own two `express.static` lines after the gate.
3. **npm install + the new app's own tests.** A failing test stops everything before any shared file is touched.
4. **Registers it** (`register.js`): `Hub\src\apps.js` (tile with live numbers), `shared\nav.js` (top-bar button),
   `shared\tokens.css` (accent), `scripts\health-collect.ps1` (Tech row), `scripts\secrets-probe.ps1` (daily leak probe, app
   port and hub prefix), `scripts\app-audit.ps1` (the conformance table), `Hub\deploy\deploy.ps1` (post-deploy check),
   `Hub\CLAUDE.md` and `docs\infra\app-port-map.md` (table rows; the table lived in the root `CLAUDE.md` until 2026-11-08), and the root `.gitignore` (`!/<Service>/` in the top-level allowlist). Each is one inserted block at a known anchor; **a missing anchor
   changes nothing in that file and stops with a message**; running it twice changes nothing the second time; CRLF files stay CRLF.
5. **Installs the service**: own virtual account `NT SERVICE\<Service>`, the Program Files nssm copy, modify rights on its own
   folder only, auto-start with restart on failure. Waits for `/healthz`.
6. **Restarts the hub** (its own tests first) so the tile and button appear.
7. **Git** (since the 2026-10-22 monorepo): **one commit** in `C:\Apps` holding the app folder and every registry edit, pushed
   with `-Push`. It commits nothing, and says why, if any registry file already had uncommitted changes before the run (one
   commit would sweep them in) or with `-SkipRegister` (the folder is not in the root allowlist yet).
8. **Audits it**: `scripts\app-audit.ps1 -App <Name>` must report nothing bad. (Without `-Push` the one warning is the unpushed
   commit, expected.)

The household assistant needs nothing: it reads `Hub\src\apps.js` and the app's `/api/agent` and offers the tools to the right
people within 10 minutes (or at once after `POST /api/refresh`).

## Deleting things (I2-3, 2026-12-11)
The scaffold has no delete of its own. When the new app deletes something a person typed, give it Undo and "Recently deleted" with
`require("../../family-core/trash").make()` or `.soft()` (shared\STYLE.md, "Recently deleted"); do not write another copy.

## Undo: `scripts\remove-app.ps1 -Name "Garden Log" [-Yes]`

Preview by default. With `-Yes` (elevated) it stops and deletes the service, removes exactly the lines `register.js` added
(`register.js --remove 1`), deletes the app folder **including its database**, and restarts the hub. It refuses any folder
without `.scaffold.json`, so it can never be pointed at a real app. The marker is deleted last, so a blocked deletion can be
retried. It does not commit: it prints the one `git commit` that records the removal.

## Tests

`node --test test/*.test.js` in this folder (13 tests, ~15 s; run them from a full `C:\Apps` checkout: they copy the real registry files): input validation including hostile blurbs, a complete generation
with no leftover tokens, the generated app passing its **own** tests (using Aquarium's `node_modules` via `NODE_PATH`), every
registry edit applied and the edited files still parsing (PowerShell's own parser for the `.ps1` files, `node --check` for
`nav.js`), idempotence, a missing anchor, line endings, and register-then-unregister restoring every file byte for byte.

## Verified live 2026-10-19

A throwaway app ("Scratch Pad", port 8899) went through all 8 steps in about a minute: service under its own account, tile and
button in the hub, audit clean, the assistant offering its tools to a kid after one refresh. `remove-app.ps1` then restored all
nine shared files to their exact SHA-256 hashes. (Then it still made one repo per app; the monorepo commit in step 7 replaced
`-CreateRepo` on 2026-10-22 and was tested against a copy of the tree, not live.)

## Gotchas learned building it

- Windows PowerShell 5.1 turns any text a native command writes to stderr (git's harmless "LF will be replaced by CRLF") into a
  terminating error under `$ErrorActionPreference = 'Stop'`: the git step relaxes it and checks exit codes.
- A shell whose working directory is inside the folder blocks its deletion (`remove-app.ps1` steps out first).
- Do not put an emoji literal in a `.ps1` (5.1 reads it with the wrong encoding): `new-app.ps1` builds the default one from its
  code point.
- Adding a colour: put it in `shared\tokens.css` (dark and light) and add its name to the list in `generate.js` (`palette`).

## Service worker rule (since 2026-11-05)

`test\sw.test.js` checks that the template serves the generated worker (no `cacheApi: true`) and that every adults-only app, plus Grades, keeps `/api` answers out of the cache, whether the app has its own `public\sw.js` or a generated one. `scripts\app-audit.ps1` never looked at the worker file, so it needed no change.
