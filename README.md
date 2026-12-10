# Debrief

Find what went wrong in an FRC robot's Driver Station log and see it on your robot's own CAD,
on a computer or in a Meta Quest headset.

## Install

Download the installer from the [latest release](https://github.com/rishanreddy/debrief/releases/latest):

| Computer | File |
| --- | --- |
| Mac, Apple silicon | `Debrief-<version>-arm64.dmg` |
| Mac, Intel | `Debrief-<version>.dmg` |
| Windows | `Debrief-<version>-Setup.exe` |
| Linux | `Debrief-<version>.AppImage` |

The app is not code-signed, so the first launch asks once:

- **Mac:** drag Debrief to Applications, right-click it and choose **Open**. If macOS still
  refuses, run `xattr -dr com.apple.quarantine "/Applications/Debrief.app"`.
- **Windows:** if SmartScreen appears, choose **More info**, then **Run anyway**.

Windows and Linux update themselves. On a Mac, Debrief tells you when a new version is out.

## Use it

1. **Connect AI** (optional): OpenCode, ChatGPT, OpenRouter, an API key, or Ollama on this
   computer. Without AI, Debrief still runs its basic checks.
2. **Add your robot:** upload the original `.glb`, or the `.gltf` export folder. Debrief asks
   only what the part names leave unclear, such as which part is the roboRIO.
3. **Review a log:** drop a `.dsevents` or `.wpilog` file. Each issue shows what was recorded,
   possible causes, what to check, and where on the robot to look.
4. **Use a headset** (optional): choose **Turn on headset access**, open the address shown in
   Quest Browser on the same Wi-Fi, and enter the code.

## Your data

Logs, CAD, and reports stay on this computer. AI keys are kept in the system keychain. A
connected AI receives decoded log readings, part names, and your optional robot description;
original files never leave the computer. CAD is never converted or simplified.

## Development

Requires [uv](https://docs.astral.sh/uv/) and Node.js 22.12 or later.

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
npm start --prefix desktop     # run the window against the source
npm run package --prefix desktop   # build the installer into desktop/release/
```

To release, set the version in `desktop/package.json` and push a matching tag such as `v1.0.1`.
GitHub Actions tests it, builds every installer, and attaches them to a draft release.
