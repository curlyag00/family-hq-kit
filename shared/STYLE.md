# Family Apps — design + hosting standard

Adopted 2026-10-08 at the user's request: **every app in `C:\Apps` looks like
the Picks app and lives in the family hub.** New apps follow this from day one.

The one installed app is **Family HQ**, **`https://apps.family.example`** (`C:\Apps\Hub`,
NSSM `FamilyHub`, `127.0.0.1:7800`). Each app is proxied under `/<key>/` and
still works on its own port/hostname.

## Files in this folder

| File | What |
|---|---|
| `tokens.css` | **The one palette**: colours (dark + light), type, radii, spacing, self-hosted font-faces, accents per app, the theme switch. Change a colour here and nowhere else. |
| `family.css` | Imports `tokens.css`, then the components (cards, tiles, buttons, forms, lists, tags, chips, sheet, toast, subtabs, section head, kv, note, error state, progress, skeleton). |
| `theme.js` | Light / dark. Follows the device until someone taps the switch; the choice is remembered (one origin on the hub, so it applies to every app). Load it **first**, before the CSS. |
| `ui.js` | `familyUI`: `toast`, `twoTap`, `confirm` (modal Cancel / OK, resolves true/false; HB2-7), `quickDates` (Today / Tomorrow buttons by a date input), `sheet`, `loading`, `empty`, `error` (with Retry), `load`. |
| `nav.js` | The top bar linking every app, and it puts the theme switch in the page header. Private apps (Grammy) only show for Alex. |
| `fonts\` | Inter + Bricolage Grotesque (variable woff2, latin + latin-ext, OFL). No Google Fonts requests anywhere. |
| `STYLE.md` | This file. |

Every app serves this folder at **`/_shared/`** from disk (no copies), and
links it **relatively**:

```html
<script src="_shared/theme.js"></script>           <!-- first: sets light/dark before paint -->
<link rel="stylesheet" href="_shared/family.css">
<link rel="stylesheet" href="styles.css">          <!-- the app's own layer, after -->
<script src="_shared/nav.js" defer></script>
<script src="_shared/ui.js"></script>              <!-- toast, two-tap, error/loading/empty states -->
<body data-app="house">                            <!-- sets the accent -->
```

**Pages with their own component CSS** (the Picks hub and sport pages, Ledger) link **`tokens.css`
only**, not `family.css`: their class names (`.card`, `.btn`, `h2`, inputs...) collide with it. They
still get the palette, both themes and the fonts. The Grammy kiosk is self-contained (its tablet reaches
it through a public hostname where `/_shared/` is behind Access).

How each stack mounts it (mount it **before** any catch-all route):

- Express: `app.use("/_shared", express.static(path.join(__dirname, "..", "shared")))`
- FastAPI: `app.mount("/_shared", StaticFiles(directory=<C:\Apps>/"shared"))`
  right after `app = FastAPI(...)` — Picks' `/{sport}/{path}` route and
  Ledger's SPA fallback both swallowed it when mounted later.
- Bare `http` servers (Family, Dinner Duel): a `/_shared/` branch in the
  static handler, with a path-traversal check.

## Look

- **Light and dark** (2026-10-18). Dark navy `#0b1220`, two soft radial glows, cards `#131c2e` with a
  1px `#25324d` line, 20px radius, deep shadow; light is the same palette darkened so every accent
  passes AA as text on white. Always use tokens, so both themes work: `--on-accent`, `--on-good/warn/bad`
  (text on a solid fill), `--good-line` etc. (status borders), `--line-strong` (form-control borders).
  Canvas/SVG code reads colours with `getComputedStyle` at draw time and re-draws on the `themechange`
  event (see Recomp's `charts.js`).
- **Bricolage Grotesque 800** for headings and big numbers, **Inter** for
  everything else; numbers use `font-variant-numeric: tabular-nums`.
- Page header: small uppercase **kicker** in the accent, a big `h1`, a muted
  `.lede`.
- One **accent per app** (`data-app` → `--accent`): hub/house gold, turf
  grass, family orange, dinner pink, aquarium sky, picks ice, ledger mint,
  recomp purple, remodel copper (`--copper` #e08a5b, warm terracotta, apart from family orange).
  Add a new app's accent in `family.css` *and* its colour in `nav.js`.
- **Never name an app class `warn`, `bad` or `good`**: those are family text
  colours (Aquarium turned a whole card orange). Prefix them (`lvl-warn`).
- Meaning colours are fixed: `--good` green, `--warn` amber, `--bad` red. Never
  use the accent to mean "good".
- Status as **tags** (uppercase 10.5px, solid fill), not coloured text alone.
- No `alert()`/`confirm()`: destructive actions are two-tap buttons; feedback is
  a `.toast` (with Undo where possible).
- An app's own CSS uses tokens (`var(--surface)`), never raw hex.
- **Tabs: ONE standard, the Picks bar (2026-11-14).** An app with more than one section uses `<nav class="subtabs icons" aria-label="...">` as the FIRST child of `.wrap`
  (above the header), each tab `<a href="#x"><span class="ic" aria-hidden="true">🏡</span><span class="lb">Label</span></a>` (or a `<button>`); the current one gets `class="on"`.
  `family.css` gives it Picks' exact size and look: five columns, max 560px, sticky under the family bar, emoji 19px over an 11.5px / 600 Inter label, 52px tall, 12px corners,
  accent text + outline when current, stacked rows (never sideways scrolling). **Do not restyle it per app and do not use pills / chips / `.seg` for page sections.** Apps that
  do not load `family.css` (Ledger: `.pills.icons`; Recomp: `js/nav.js`; Games `.gnav`; Deals `.dnav`) carry a copy of the same values; change all of them together.
- **App icons (2026-12-09): ONE sprite, `shared/icons/apps.svg`,** symbol `app-<key>` per app (Lucide line icons, ISC, `icons/LICENSE-lucide.txt`; Grammy, Hot Tub, Picks, Run drawn in the same 24px / stroke-2 style). Made by `scripts/brand/make-app-icons.js` (map + drawings there; rerun it, never hand-edit). `nav.js` loads it once into the page and draws the top bar, the phone sheet and the hub's app tiles with `famIcon(key, emoji, colour)` (`familyIcons.html`; hub: `HomeCore.iconHtml`): `<svg class="famic"><use href="#app-key">` plus the emoji, which shows until `<html data-famicons>` is set and stays if the sprite fails. **A new app needs a symbol** (`shared/test/app-icons.test.js` fails otherwise). Icon tabs inside apps keep their emoji.
- **Long single page (Media, Tech)? Add a jump bar:** `familyUI.jumpBar([{ el: sectionEl, icon: "💾", label: "Storage" }, ...])` (ui.js) draws the same tab bar, one tile per section, tap = scroll there, the section you are in is highlighted. A red badge = problems (`.dot.bad` in the section), amber = warnings (`.dot.warn`, `.err`); add `bad` / `warn` counts, or `dom:false`, per item when the dots do not tell the truth. Call it again after each redraw. Use it only when a page has four or more sections.
- **Touch targets are 44px** (`--hit`). `.btn`, `.subtabs`, inputs and list rows already are; a small
  control (`.btn.small`, `button.chip`) keeps its look and gets an invisible 44px tap area. Checkboxes 20px+.
- **Text passes WCAG AA** in both themes: `--faint` (tertiary) is 4.95:1 on a raised surface; never dim text
  with `opacity`, use `--muted` / `--faint` / `--disabled`.
- **Every load failure is an error state, not an empty state**: `familyUI.error(el, err, retry)`: a plain
  sentence, the technical detail small, a **Try again** button. `.empty` means "nothing here". A failed
  save is a toast; a failed load is shown in the view, not both.
- **The 16px rule:** inputs are 16px, or iOS zooms the page on focus.

## Rules every app must follow to live in the hub

**Today page (2026-10-16):** an app with things to do adds `GET /api/today` (no login; cheap) and a `today`
path in `Hub\src\apps.js`. Contract and examples: `C:\Apps\Hub\CLAUDE.md` "Today page".

**Starting a new app (2026-10-19): do not copy files by hand, run `C:\Apps\scripts\new-app.ps1`** (elevated). It writes an
app that already follows every rule below, registers it (rule 8 and the Tech page, secrets probe and audit), installs the
service under its own account and checks the result with `scripts\app-audit.ps1`. See `scripts\new-app\README.md`.

1. **Relative URLs only** in pages and scripts: `api/x`, `styles.css`,
   `sw.js`, `manifest.webmanifest` — never `/api/x`. The hub strips the
   `/<key>` prefix, so the server still sees `/api/x`.
2. Service worker registered relatively (`register("sw.js")`), cache list
   relative, and any path test done on the path **relative to the worker's
   scope** (see `C:\apps\bodycomp\public\sw.js`). Never cache redirects.
   **The app shell (html / js / css) must be NETWORK-FIRST**, cache only as an
   offline fallback, and fetch with `{ cache: 'no-cache' }` (copy
   `C:\Apps\House\public\sw.js`). A cache-first worker made Turf run the new page
   with the old script (`caches.match()` searches every cache). The bigger cause is
   **Cloudflare**: it caches .js/.css for 4 hours and rewrites their Cache-Control
   unless the response is `private`. The hub adds `private, no-cache` to every text
   asset (see `C:\Apps\Hub\CLAUDE.md`); an app served on its own hostname, outside
   the hub, must send that header itself. When a worker is replaced, reload open
   pages once (see `C:\apps\lawn-app\public\sw.js`).
   Family and Dinner Duel still have cache-first workers: convert them before
   the next change to their front ends.
3. Server redirects may stay absolute (`/login.html`); the hub rewrites
   `Location`. A `next=` parameter must be **app-relative** (`./page`), see
   Recomp's `login.js`.
4. Cookies may use `Path=/`; the hub rescopes them to `/<key>/`, so two apps'
   `session` cookies never collide on one origin.
5. Identity comes from Cloudflare Access's `Cf-Access-Authenticated-User-Email`
   header, which the hub passes through.
6. **Serve an allowlist, never the app folder.** Dinner Duel served its `.env`
   (API keys) and `.git` to the LAN until 2026-10-08 because its static
   handler served everything in its directory.
7. **Serve `_shared/` (and your own html/js/css) with `Cache-Control: private, no-cache`.**
   Every app does since 2026-10-09: Express `express.static(dir, { setHeaders: (res) =>
   res.setHeader("Cache-Control", "private, no-cache") })`, FastAPI a `StaticFiles` subclass
   (see `C:\Apps\Ledger\backend\app.py`). Without `private`, an app's own hostname (no hub in
   front) let Cloudflare keep the old top bar for 4 hours after the 2026-10-09 redesign.
   Don't put a fixed `?v=` on `_shared/nav.js`: a tag that never changes defeats the refresh.
8. Add the app to `C:\Apps\Hub\src\apps.js` (target port, `private`, optional
   `summary` for a live tile) and to `nav.js`, then `C:\Apps\Hub\deploy\deploy.ps1`.
9. **Phones have a bottom bar (2026-12-09).** Under 760 px `nav.js` swaps the top row for a bar fixed
   to the bottom (Home · this app · Apps · Alerts · More) and sets `--fambar-h` (0 elsewhere, and 0 in
   Games while a game is open, `html.bj-open`). Anything you pin to the bottom adds it:
   `bottom: calc(20px + var(--fambar-h, 0px))` (a sticky bar: `bottom: var(--fambar-h, 0px)`). `.toast`
   is lifted by `nav.js` itself; `<dialog>` sheets sit above the bar anyway. A page that must not have
   the bar (a kiosk screen) puts `data-nofambar` on `<html>`.

## Exceptions

- **Wall Dashboard** (`C:\Apps\Dashboard`, kiosk on the Pi) is deliberately
  **not** in the hub or this style — it is a glanceable wall display matched
  to a reference layout (user's decision, 2026-10-08).
- **Picks** and the 7 sport pages keep their own component CSS but no longer their own copy of the
  tokens (2026-10-18): they link `tokens.css`. A sport's accent is `--ice` set in its `:root` (e.g.
  `--ice: var(--red)` for NFL); `--ice-deep`, the filled-button colour, derives from it.
- **Ledger** (React) keeps its own token *names* and components; its `:root` maps them to the shared
  tokens, and `ThemeToggle.jsx` is its light/dark switch.
- **Grammy kiosk** (iPad) is self-contained and dark-only: large type, no `_shared/` dependency.

## Hub search (2026-10-24)

An app that holds things people look for can answer the hub's search box: set `search: true` on its `apps.js` entry and serve `GET /api/search?q=` returning
`{ "results": [{ "kind": "Thing", "title": "Oven", "detail": "Kitchen · GE", "link": "#things" }] }`. Rules: 2+ characters, at most ~12 hits, `LIKE ... ESCAPE` with the person's
wildcards escaped, `link` is app-relative (a hash route or path; the hub prefixes `/<key>`), an https `link` only with `"external": true`, never a secret or reference number. See
`House\src\server.js` and `Hub\CLAUDE.md` ("Search").

## Charts: `_shared/charts.js` (INT-6, 2026-11-05)

One place for small SVG charts instead of hand-rolled copies. Load `<script src="_shared/charts.js"></script>` before your own script and add `'_shared/charts.js'` to the service worker `SHELL` (and bump its cache name). Global `familyCharts`; pure (numbers in, SVG string out), colours are tokens or `currentColor` only, every chart has `role="img"` and the `aria-label` YOU pass (write the words: the helper never invents a claim), outside text is escaped.

- `sparkline(values, {target, label, w, h, pad, minPoints, cls})`: tiny trend line, `""` under 3 points.
- `bandChart([[x, y]...], {bands:[{from, to, tone}], marks:[x], yMin, yMax, label, empty, color(y)})`: line over OK / bad bands (`null` = to the edge), dashed marker lines, per-dot colour.
- `timeline([{at, label, tone}], [from, to], {now, label})`: markers on a time axis.
- `lineWithProjection(history, {mid, low, high, size, freed}, {label, yTick, xLabel, sizeLabel})`: history, dashed projection, low / high band, a "full" line. Classes `hist proj band cap free freedot grid` match the Media page CSS.

Tests: `node --test scripts\shared-test\charts.test.js` (not in `shared\`, which every app serves to browsers). Adopted 2026-11-05: Aquarium, Hot Tub and Media. Still hand-rolled: Vehicles/Chores rings and diagrams stay as they are.

## Rows and chips on a phone (2026-11-12)

- A `.row` wraps: `.main` keeps at least 160 px and `.end` (buttons) drops below it, right-aligned, when they do not fit. Before this, a row with three or four buttons squeezed its text to one letter per line at 360 px (Hot Tub upkeep, Vehicles reminders). Put any number of buttons in `.end`; do not give `.end` a fixed width.
- A `button.chip` / `a.chip` never grows past its row (`max-width: 100%`) and a long label wraps.
- Check: the read-only sweep (every hub app at 360 px, narrowest `.row .main` and sideways scroll) found nothing under 160 px after the change.
- (Same day) `.tag` is no longer `nowrap`: it never grows past its row and wraps only when it does not fit (a long Grades change chip pushed the page sideways). `.row > .grow` (Grades, Chores, Run, SmartHome, Family Tree, Grammy) gets the same text-column rule as `.row .main`.

## Text size (HB2-6, 2026-11-12)
`theme.js` also defines `familyText` (normal / large / larger, in localStorage `parker-textsize`, applied as `<html data-textsize>` before the page paints) and `nav.js` puts an **A+** button beside the theme button. `tokens.css` zooms the page 1.15x / 1.3x (`zoom` scales every px size, including an app's own CSS, which is why it is not done by changing tokens). Opt-in and per device, so nothing changes until someone taps it. Rollback: delete the `:root[data-textsize]` rules in `tokens.css` (the button then does nothing). Pages that do not load `theme.js` are not affected. Tests: `shared/test/text-size.test.js`.

## Print kit and CSV (I2-6, 2026-11-13)
`shared/print.css` (link it with `media="print"`): hides the nav, buttons and `.no-print`, white paper, keeps cards and rows whole across pages, `a.print-url` shows its address, a "Page N of M" footer. `familyUI.csv(rows)` (RFC 4180 quoting; a cell starting `= + - @` gets a leading apostrophe so a spreadsheet never runs note text as a formula; plain negative numbers are left alone) and `familyUI.download(filename, text)` (Blob link, UTF-8 BOM for Excel) in `shared/ui.js`; tests `shared/test/ui-csv.test.js` (run `node --test shared\test\*.test.js`). First adopter: Aquarium's History "Download CSV". Vehicles history, Recomp and Ledger keep their own print pages.

## v3 components (Visual polish v3, 2026-12-05; piloted in Games and Turf, approved by Alex)

More personality, less text. Two moods: **playful** (Games, Chores: add class `v3-playful` on `<body>` for pop-in and pulsing pills) and
**calm** (everything else: depth, soft gradient, big numbers, no bouncing). All motion is off with reduced motion. Classes in `family.css`, helpers in `ui.js`:

- **Headline card** `.v3-hero`: kicker `.v3-k`, one big `h2`, one line with a `.v3-num`, one action; `.v3-side` (e.g. a ring) on the right, `.v3-wide` for a
  full-width strip under it. ONE per screen, at the top: the thing that needs you next.
- **Tile grid** `.v3-grid` of `.v3-tile` (`familyUI.tile({...})`): a colour band (`--tile`, default the app accent) with an emoji / picture or a `big` number, a
  `.v3-pill` (`todo` yellow, `good`, `warn`, `quiet`) for today's status, then title, one line, buttons. Order: what needs you first.
- **Compact tile** `.v3-grid.mini` of `.v3-tile.mini` (hub home, House rooms): band on the left with the emoji, the pill inline under the title, one or two lines;
  two per row on a phone, three from 640 px. Use it for long lists where full tiles would make the phone page longer.
- **Ring** `familyUI.ring(pct, label)` and **track** `familyUI.track([{pct, title}], label)`: progress, and recent events on a time strip.
- **Less text:** detail that does not need to sit open goes in `<details class="v3-more">`; footnotes leave the main screen; an empty card is not shown.
- **Two columns** on wide screens: `.v3-cols` around two `<div>`s (from 1000 px), with `.wrap.wide`.

Pictures: openly licensed only, listed in `shared/illustrations/LICENSES.md`, 40 KB or less each. Before / after shots for every app in `_design-audit/v3/<app>/`.

## Recently deleted (I2-3, 2026-12-11)
A delete of something typed by hand never loses it on a mis-tap: the toast says "Deleted" with **Undo** (`familyUI.toast(msg, { undo })`), and the
app keeps it in a "Recently deleted" fold for 30 days (7 for Vehicles' quick entries) with **Put back**. Build it on `family-core/trash.js`, never a
new copy: `make()` (snapshot before the normal delete; no query changes) for an app with many queries on the table, `soft()` (`deleted_at` column,
`live()` in every query, one test per query path) for a small app or rows whose files must stay put. The file's header says how to pick.
