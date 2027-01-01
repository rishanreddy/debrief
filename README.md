<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.png">
    <img alt="Debrief: see what went wrong in your FRC robot's log, pinned to the part on your own CAD." src=".github/assets/banner-light.png" width="880">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/rishanreddy/debrief/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/rishanreddy/debrief?include_prereleases&style=flat-square&color=3b6ff5&label=release"></a>
  <a href="https://github.com/rishanreddy/debrief/actions/workflows/checks.yml"><img alt="Checks" src="https://img.shields.io/github/actions/workflow/status/rishanreddy/debrief/checks.yml?branch=main&style=flat-square&label=checks"></a>
  <img alt="macOS, Windows, Linux" src="https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-18181b?style=flat-square">
  <img alt="Meta Quest" src="https://img.shields.io/badge/Meta%20Quest-WebXR-18181b?style=flat-square">
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#use-it"><b>Use it</b></a> ·
  <a href="#headset"><b>Headset</b></a> ·
  <a href="#your-data"><b>Your data</b></a> ·
  <a href="#development"><b>Development</b></a>
</p>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/report-dark.webp">
  <img alt="A Debrief report: numbered findings beside the robot, with the selected part marked on the CAD." src=".github/assets/report-light.webp">
</picture>

<br><br>

Debrief reads a Driver Station log and lists each possible problem it finds. For each one it shows
what the log recorded, what might have caused it, what to check, and where that part sits on
**your robot's own CAD**. You can review it on a computer or walk around it in a Meta Quest headset.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/flow-dark.png">
  <img alt="Three steps: check a log, find it on the robot, review in VR." src=".github/assets/flow-light.png" width="880">
</picture>

## Install

Download the installer for your computer from the [releases page](https://github.com/rishanreddy/debrief/releases).

| Computer | File |
| --- | --- |
| Mac, Apple silicon | `Debrief-<version>-arm64.dmg` |
| Mac, Intel | `Debrief-<version>.dmg` |
| Windows | `Debrief-<version>-Setup.exe` |
| Linux | `Debrief-<version>.AppImage` |

On a Mac, open the disk image and drag Debrief into Applications. On Windows, open the installer.
On Linux, mark the AppImage executable in its file properties and open it.

Windows and Linux check for updates and can install them. On a Mac, Debrief links you to the new version.

### Beta installers

Beta Mac and Windows builds can show an unsigned-app warning. Stable Mac builds require Developer ID
signing and notarization, and stable Windows builds require Authenticode signing.

#### Mac beta

An ad-hoc-signed beta may show an Apple verification warning on first launch.

1. Open the `.dmg` and drag Debrief into Applications.
2. Open Terminal (press Command and Space, type `Terminal`, press Return).
3. Run this, then open Debrief normally:

```bash
xattr -dr com.apple.quarantine /Applications/Debrief.app
```

Run it again after installing each new version. It removes the "downloaded from the
internet" mark, so only run it on a copy you got from this repository.

To download the right `.dmg` for your Mac from Terminal instead:

```bash
tag=$(curl -fsSL 'https://api.github.com/repos/rishanreddy/debrief/releases?per_page=1' | grep -m1 '"tag_name"' | cut -d'"' -f4)
arch=$([ "$(uname -m)" = arm64 ] && echo -arm64)
file="Debrief-${tag#v}$arch.dmg"
curl -fL -o "$file" "https://github.com/rishanreddy/debrief/releases/download/$tag/$file" && open "$file"
```

#### Windows beta

If SmartScreen says "Windows protected your PC", choose **More info**, then **Run anyway**.

If your browser blocks the download, run these in PowerShell:

```powershell
$releases = Invoke-RestMethod 'https://api.github.com/repos/rishanreddy/debrief/releases?per_page=1'
$release = @($releases)[0]
$installer = $release.assets | Where-Object { $_.name -like 'Debrief-*-Setup.exe' } | Select-Object -First 1
if (-not $installer) { throw 'The latest Debrief release has no Windows installer.' }
curl.exe --fail --location --output $installer.name $installer.browser_download_url
& ".\$($installer.name)"
```

## Use it

<img align="right" width="420" alt="The Debrief home screen with a log drop zone and saved logs." src=".github/assets/home-light.webp#gh-light-mode-only"><img align="right" width="420" alt="The Debrief home screen with a log drop zone and saved logs." src=".github/assets/home-dark.webp#gh-dark-mode-only">

1. **Add your robot.** Upload the original `.glb`, or the `.gltf` export folder. Debrief asks
   only about parts whose names leave it unclear, such as which part is the roboRIO.
2. **Connect AI** (optional). Choose OpenCode, ChatGPT, OpenRouter, an API key, or Ollama on
   this computer. AI finds more and explains it for your robot. Without AI or internet, Debrief
   still runs its basic checks and shows where to start looking.
3. **Check a log.** On the Driver Station computer, each new match log is listed by itself: press
   **Check this log**. Anywhere else, drop in a `.dsevents` or `.wpilog` file. Each issue gets a
   number, and the same number marks the part to check on the robot.
4. **Share it.** **More options** → **Download report** saves one page that anyone can open without Debrief.
5. **Review again** at any time. Earlier results and their notes are available under **More options** → **Previous reports and analysis options**. If an import stopped, **Retry import** opens the saved copy again.

### For a team

Install Debrief on the Driver Station laptop, so match logs are already there, and add the same CAD
export on each computer that will use it. Do this before an event: the download and AI sign-in need
internet, and the basic checks do not. Each computer keeps its own logs and notes.

<br clear="right">

## Headset

You don't install anything on the Quest. Debrief runs in **Quest Browser**, which is built into
the headset, and uses WebXR for the VR view. Add your robot model and check a log first, then
connect with a USB cable or over Wi-Fi.

### USB cable (recommended)

No Wi-Fi and no certificate warning, so it also works at events where team Wi-Fi is restricted.

1. Once for each headset, turn on
   [developer mode](https://developers.meta.com/horizon/documentation/native/android/mobile-device-setup/)
   in the Meta Horizon app on your phone.
2. Plug the Quest into the computer with a USB cable that carries data, not only power.
3. Put the headset on and allow USB debugging. Tick **Always allow from this computer**.
4. On the computer, open **Review in VR**, choose **USB cable**, and press **Open on headset**.
5. Put the headset on, choose a report, and select **Enter VR**. Keep the cable plugged in.

If the headset never appears, try another cable. On Windows you may need
[Meta's USB driver](https://developers.meta.com/horizon/downloads/package/oculus-adb-drivers/), and
on Linux the [Android USB rules](https://developer.android.com/studio/run/device).

### Wi-Fi

1. On the computer, open **Review in VR**, choose **Wi-Fi**, and select **Turn on headset access**.
2. Put the Quest on the same Wi-Fi network and open the `https://` address Debrief shows in
   Quest Browser.
3. The browser warns once that the connection is not private, because Debrief makes its own
   certificate for your network. Continue to the address anyway.
4. Enter the one-time pairing code, choose a report, and select **Enter VR**.

If the page will not load at all, allow Debrief through the computer's firewall. If you see the
certificate warning, the headset has reached Debrief. FRC event rules limit team Wi-Fi, so use the
cable at competitions.

Either way, **Show this report on the headset** (under a report on the computer) switches the
headset to it, even while you're in VR. Turn headset access off when you're done. USB uses
Google's [`adb`](https://developer.android.com/tools/adb), which ships with Debrief.

## Your data

Logs, CAD and reports stay on your computer, and AI keys are stored in the system keychain. If
you connect an AI service, it receives the decoded log readings, part names and your optional
robot description, but never the original files. Debrief never converts or simplifies your CAD.

Quit Debrief before backing up or restoring its local data. Copy the entire Debrief folder to keep
the database, original files, and saved reports together:

| Computer | Data folder |
| --- | --- |
| Mac | `~/Library/Application Support/Debrief` |
| Windows | `%APPDATA%\Debrief` |
| Linux | `$XDG_CONFIG_HOME/Debrief`, usually `~/.config/Debrief` |

To restore, keep a copy of the current folder, put the backup in its place, and reopen Debrief.
Your system keychain is separate, so sign in to your AI provider again when moving to a new computer.

## Development

You need [uv](https://docs.astral.sh/uv/) and Node.js 22.12 or later. The stack is React,
TypeScript and three.js/A-Frame for the app, FastAPI and Pydantic AI for the server, and
Electron for the desktop shell.

```sh
uv sync --locked && npm ci --prefix frontend

# Run: backend on :8000, frontend on :5173
uv run uvicorn backend.app.main:app --reload --reload-dir backend
npm run dev --prefix frontend

# Test
uv run pytest && uv run ruff check && uv run ruff format --check
npm test --prefix frontend
npm run test:e2e --prefix frontend

# After changing an API model
npm run generate:api --prefix frontend

# Desktop app
npm ci --prefix desktop
npm start --prefix desktop          # run the window against the source
npm run package --prefix desktop    # build the installer into desktop/release/
```

For a release, update `pyproject.toml`, `uv.lock`, `desktop/package.json`, `desktop/package-lock.json`,
and the generated API types together. Push a matching tag from the tested merge commit. GitHub Actions
runs the browser journeys, exercises a real Driver Station log through the bundled server, and builds
installers for Apple Silicon, Intel Mac, Windows, and Linux in a draft release. The pull request with
the new version builds the same installers without publishing them, so wait for it to pass first.

Stable tags require signing credentials in GitHub Actions. Configure `MAC_CSC_LINK` and
`MAC_CSC_KEY_PASSWORD` for the Developer ID certificate, plus `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID` for notarization. Windows uses `WIN_CSC_LINK` and
`WIN_CSC_KEY_PASSWORD`. See the [electron-builder signing guide](https://www.electron.build/v26/docs/features/code-signing/).

Before publishing a stable draft, install it on each supported platform and upgrade a copy of a
previous installation with saved logs, notes, and CAD. On a real Quest, pair by USB and Wi-Fi, open a
saved report in VR, switch reports from the computer, and turn headset access off. Complete at least
one live sign-in in the system browser and confirm the desktop app can review a real log after you
return. Browser tests use simulated headsets and providers, so these checks cover the real devices
and accounts.

<br>

<p align="center">
  <img src=".github/assets/logo.svg" width="40" alt="Debrief">
</p>
