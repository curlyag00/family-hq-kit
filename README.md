# Family HQ kit

A small set of family apps for one Windows PC at home: a **hub** with one home page and one top bar, and three sample
apps behind it (**House** upkeep, **To-do** and **Chores**). Every app is a plain Node + Express + SQLite service on its
own loopback port; the hub proxies them under `/<app>/`, decides who may open what, and shows a Today list across them.

What you get:

- **The hub** (`Hub\`): home page tiles, Today, search, What's new, notifications, and the **Tech** page (service and disk health).
- **The shared look** (`shared\`): one stylesheet and the top bar every app uses.
- **Three sample apps**: House (recurring home upkeep), To-do (tasks per person, repeats, kids' tasks) and Chores (paid chores for kids).
- **Add an app in one command** (`scripts\new-app.ps1`): a new app that meets the same standard from its first minute, registered in the hub.
- **Deploy and smoke checks** (`scripts\deploy\`, `scripts\smoke\`): `node scripts\smoke\run.js` starts everything on temp data and checks it end to end.
- **Overnight runner** (`scripts\overnight\`): the prompt and runner for letting Claude Code work through a queue file while you sleep.

Who sees what comes from one file, `access\people.json` (a made-up sample family: change it to yours).

Start with [docs/INSTALL.md](docs/INSTALL.md). This repo is exported from a working family setup; `EXPORT-LOG.md` lists what came in.

License: MIT.
