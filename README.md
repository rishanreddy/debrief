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

Debrief is in beta. Download the installer from the [releases page](https://github.com/rishanreddy/debrief/releases).

| Computer | File |
| --- | --- |
| Mac, Apple silicon | `Debrief-<version>-arm64.dmg` |
| Mac, Intel | `Debrief-<version>.dmg` |
| Windows | `Debrief-<version>-Setup.exe` |
| Linux | `Debrief-<version>.AppImage` |

The app is not code-signed, so your computer will warn you the first time.

### Mac

macOS will refuse to open Debrief the first time, because it has no Apple Developer ID. It may
say Apple could not verify it, or that it is damaged. It is not damaged.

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

### Windows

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

### Linux

```bash
chmod +x Debrief-*.AppImage
./Debrief-*.AppImage
```

Windows and Linux update themselves. On a Mac, Debrief tells you when a new version is out.

## Use it

<img align="right" width="420" alt="The Debrief home screen with a log drop zone and saved logs." src=".github/assets/home-light.webp#gh-light-mode-only"><img align="right" width="420" alt="The Debrief home screen with a log drop zone and saved logs." src=".github/assets/home-dark.webp#gh-dark-mode-only">

1. **Connect AI** (optional). Choose OpenCode, ChatGPT, OpenRouter, an API key, or Ollama on
   this computer. Debrief still runs its basic checks without AI.
2. **Add your robot.** Upload the original `.glb`, or the `.gltf` export folder. Debrief asks
   only about parts whose names leave it unclear, such as which part is the roboRIO.
3. **Check a log.** Drop in a `.dsevents` or `.wpilog` file. Each issue gets a number, and the
   same number marks the part to check on the robot.
4. **Review again** at any time, or delete a saved log you no longer need.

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

## Development

You need [uv](https://docs.astral.sh/uv/) and Node.js 22.12 or later. The stack is React,
TypeScript and three.js/A-Frame for the app, FastAPI and Pydantic AI for the server, and
Electron for the desktop shell.

```sh
uv sync && npm ci --prefix frontend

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

To release, set the version in `desktop/package.json` and push a matching tag, such as `v1.0.1`.
GitHub Actions runs the tests, builds every installer, and attaches them to a draft release.

<br>

<p align="center">
  <img src=".github/assets/logo.svg" width="40" alt="Debrief">
</p>
