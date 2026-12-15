# Install (Windows 11)

About 20 minutes. Everything runs on one PC that stays on; phones reach it through the hub.

## 1. Tools

1. **Node.js 22 LTS** through **nvm for Windows**, so `node` lives at `C:\nvm4w\nodejs\node.exe` (the service scripts use that path;
   with another Node install, change `$Node` at the top of each `deploy\install-service.ps1`).
2. **Git for Windows**.
3. **NSSM** (the service wrapper), from nssm.cc: put `nssm.exe` on the PATH (for example in `C:\Program Files\nssm\`).

## 2. Get the code

```powershell
git clone <this repo> C:\Apps
cd C:\Apps
foreach ($d in 'Hub', 'House', 'Todo', 'Chores') { Push-Location $d; npm ci --ignore-scripts; Pop-Location }
node scripts\smoke\run.js
```

(`--ignore-scripts` because the SQLite package already carries its Windows binary; without it npm tries to compile it and asks for Visual Studio.)

The scripts expect the repo at `C:\Apps`. The smoke run starts the hub and the three apps on temp data and should end with
`all ... checks passed`.

## 3. Your family

Edit `access\people.json`: one `private` person (you, the owner: sees everything, including Tech), `adult`s, and `kid`s.
Use the email addresses people sign in with. The apps read this file on every request, so no restart is needed later.

Then make the signing keys the hub uses to tell the apps who is asking (prints no key material, never overwrites):

```powershell
node access\make-viewer-keys.js
```

## 4. Run it as services

From an **elevated** PowerShell:

```powershell
foreach ($d in 'Hub', 'House', 'Todo', 'Chores') { & "C:\Apps\$d\deploy\install-service.ps1"; nssm start ($(if ($d -eq 'Hub') { 'FamilyHub' } else { $d })) }
& C:\Apps\scripts\setup-health-task.ps1     # the Tech page's health snapshot, every 5 minutes
node C:\Apps\scripts\seed-sample.js           # optional: a few sample tasks and chores to look at
```

Open `http://127.0.0.1:7800/` on the PC. Ports: hub 7800, House 7801, Chores 7802, To-do 7803.

## 5. Reaching it from phones

Every service listens on `127.0.0.1` only. The hub trusts the sign-in header that **Cloudflare Access** adds
(`Cf-Access-Authenticated-User-Email`), so put the hub behind a Cloudflare Tunnel with an Access policy that lists your
family's emails, and never open port 7800 to the network directly: anyone who can reach it could claim to be anyone.

## 6. Add an app

```powershell
C:\Apps\scripts\new-app.ps1 -Name "Garden Log" -Port 7810 -Accent grass -Blurb "Plant care and watering."
```

It writes `C:\Apps\GardenLog\`, runs its tests, registers it in the hub, the top bar and the Tech page, installs its
service, restarts the hub and makes one commit. `scripts\remove-app.ps1 -Name "Garden Log" -Yes` undoes it.
