# RoboDiag VR

A browser-based FRC robot inspection tool. Load an Onshape CAD assembly, select its
parts, activate a simulated failure, and see the affected component highlighted.
The same diagnostic report drives the desktop dashboard and the floating panels
in an A-Frame WebXR workspace.

**All current diagnostics are demonstration data.** There is no robot connection,
log parser, AI provider, database, or authentication system. The VR scene and
controller interactions are implemented; physical Quest 2 compatibility and
frame rate still require headset testing.

## Run on macOS

Use Node 22.12+ and Python 3.11+. This project is pinned to Python 3.12 and was
initialized with `uv init`. `uv sync` creates `.venv` and installs the locked
Python dependencies; it can download Python 3.12 if needed.

```bash
brew install uv node
cd RoboDiagVR
./run setup
```

Run these commands from your cloned repository. No virtual-environment activation
is needed. `./run setup` installs the Python and npm lockfiles.

An environment file is optional. Use `cp .env.example .env` when you need custom
settings. Both launchers read it automatically. Leave certificate fields empty
for normal localhost development.

Start the API in one terminal, from the repository root:

```bash
./run backend
```

Start Vite in a second terminal, also from the repository root:

```bash
./run frontend
```

Open http://localhost:5173. Vite proxies `/api` to FastAPI, so the browser uses one
origin. API documentation is at http://localhost:8000/docs.

The frontend uses **Vite** for development, live updates, the API proxy, and
production builds. `./run` is a repository-local launcher, so use the `./` prefix.
`./run help` lists all commands.

## Build and serve from FastAPI

```bash
./run build
./run serve
```

Stop an existing API process on port 8000 before starting this command. Open
http://localhost:8000. FastAPI serves the compiled page, JavaScript, CSS, local
fonts, Draco decoder, CAD assets, and API from one origin. Restart FastAPI after
the first build so its static mounts are created. Rebuild after changing files
in `frontend/public/` or frontend environment values.

Use **one worker**. Demo state is in memory, is shared by clients of that process,
and resets on restart. Each scenario replaces the previous scenario. The browser
refreshes the report every 10 seconds and immediately after an activation.

## Use the workspace

- Drag the robot viewer to orbit. Scroll or pinch to zoom.
- Click a part to select it. Cyan indicates selection, amber a warning, and red a
  critical finding. Fault severity takes precedence over selection color.
- Use Front, Top, 3D, zoom, focus, fullscreen, and reset controls in the viewer.
  R resets the camera and model; Escape clears selection when the canvas has focus.
- Activate Motor disconnect, Drivetrain issue, or Sensor failure below the viewer.
  Choose a finding in Diagnostics to select and focus its component.
- Clear faults to restore the original CAD materials and clear selection.
- Browse logical components or search the CAD hierarchy. Select any named or
  unnamed node, including parts hidden behind other geometry.
- Isolate selection to inspect its original geometry alone. Hide selection to
  reach parts behind it. Show all restores visibility; no CAD part is deleted.
- Balanced and Detail change rendering resolution and VR foveation. They keep
  the same geometry. The viewer reports draw calls, triangles, and render-loop FPS.
- Enter VR becomes available only when a secure browser supports `immersive-vr`.
  Desktop inspection works when WebXR is unavailable.

Inside VR, use either controller's trigger to select parts and the floating
controls. The right panel shows the current component, severity, simulated log
timestamp, and fault description. Overview, Checks, and Evidence have separate
pages so the text has space. The left panel has scenario buttons and controls to
rotate, resize, reposition, isolate, and hide parts. Reset view,
Clear faults, Clear selection, and Exit VR are implemented. Reset and fault
selection do not move the headset camera. Head movement comes from WebXR's
`local-floor` pose.

Hold either grip to move the model. Hold both grips to resize and turn it around
your hands. The headset camera follows physical movement only. Y resets the model,
B restores all parts, and A places the panels in front of your current view.
The in-scene buttons provide the same basic inspection controls without gestures.

## Open on Quest 2 through HTTPS

A plain HTTP LAN URL supports the 2D dashboard but cannot normally start immersive
WebXR. Use a trusted HTTPS connection. The quickest method needs no headset
certificate installation and uses a temporary
[Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

For the built application, run the production commands above, then in another
terminal:

```bash
brew install cloudflared
cloudflared tunnel --url http://localhost:8000
```

Open the generated `https://...trycloudflare.com` URL in Quest Browser. Wait for
the CAD model to load, then select Enter VR and accept the browser's permission
prompt. The URL is public while the tunnel runs. Ctrl+C stops the tunnel. This is
a testing method, not a persistent hosting setup.

For Vite development with live updates, keep FastAPI running on 8000 and start:

```bash
cloudflared tunnel --url http://localhost:5173
```

Copy only its exact hostname into `.env`, for example:

```dotenv
DEV_TUNNEL_HOST=your-generated-host.trycloudflare.com
```

Restart Vite with `./run frontend`. The configuration permits that
specific host and uses a secure HMR WebSocket on port 443. Leave `DEV_HTTPS_CERT`
and `DEV_HTTPS_KEY` empty for this HTTP-to-HTTPS tunnel method. Do not disable
Vite host validation or browser security settings.

Local LAN HTTPS is also supported if the Quest browser trusts your development
CA. On macOS, create a certificate for the Mac's actual LAN IP:

```bash
brew install mkcert
mkcert -install
mkdir -p .certs
mkcert -key-file .certs/dev-key.pem -cert-file .certs/dev-cert.pem localhost 127.0.0.1 "$(ipconfig getifaddr en0)"
```

Set `DEV_HTTPS_CERT=.certs/dev-cert.pem` and `DEV_HTTPS_KEY=.certs/dev-key.pem` in
`.env`, clear `DEV_TUNNEL_HOST`, and restart Vite. Open
`https://YOUR_MAC_LAN_IP:5173`. The Mac's CA trust does not automatically extend
to Quest. Use the trusted tunnel method if you cannot install and trust that CA
on the headset. A certificate warning is not a verified secure setup. Keep keys
in the ignored `.certs/` directory. See [mkcert's instructions](https://github.com/FiloSottile/mkcert).

Follow [the physical Quest test procedure](docs/quest-test.md) before calling the
headset experience verified. No physical headset test has been performed here.

## Supplied Onshape model

Your export is installed at:

```text
frontend/public/models/robot/robot.onshape.gltf
```

This is a byte-for-byte copy of the original `Combined Assembly.gltf`, also
preserved at `assets/source/robot.onshape.gltf`. The two copies have the same
SHA-256. The original is 196,869,174 bytes, about 188 MiB. Both large files are
ignored by Git; back them up or distribute them separately. A fresh clone can
use the demo robot until its team installs an export. The earlier converted
sample and conversion script have been removed from the active application.

The source contains 1,291 CAD nodes and 44,134 glTF faces across 253 mesh
definitions. The loaded assembly instantiates 70,446 source meshes and
3,113,904 triangles. All remain available to the inspector and mapping layer.
The browser creates temporary render buffers for compatible faces **inside an
individual CAD part**, with no vertex welding, quantization, decimation, or
re-export. It preserves the original objects, materials, hierarchy, and metadata.
Hits on a render buffer resolve back to the original part. Separate parts are
never joined. An unsupported layout keeps its original rendering path.

The supplied profile applies a -90° display rotation on X to place this export
upright. It is scoped to its named CAD hierarchy. A different team's hierarchy
starts with neutral orientation and unassigned CAD roles. Orientation and role
assignments are configuration outside the model; downloaded maps include their
hierarchy key so renaming the same export does not invalidate the configuration.

## Set up another team's robot

1. Replace the contents of `frontend/public/models/robot/` with your export.
   Include exactly one `.gltf` or `.glb`, its external `.bin` files, textures,
   and subdirectories. Any filename works, including spaces. Nested export
   directories work too. Preserve every resource's relative path.
2. Run `./run frontend` and `./run backend`, then open http://localhost:5173.
   Reload the page if those servers are already running. Vite discovers the
   model automatically, and the viewer centers and scales it proportionally.
   Use the CAD orientation controls in Team component setup if its up-axis needs
   correction. That display rotation is saved in the mapping, not in the CAD file.
3. Open **CAD hierarchy** in the component inspector and select a known motor,
   sensor, or assembly. Open **Team component setup** below it, choose the role,
   and select **Assign selected part**. Repeat for parts that belong together.
   Clear old assignments for that role when replacing the supplied mapping.
4. Test Motor disconnect, Drivetrain issue, and Sensor failure. They use
   `intake_motor`, `front_left_drive_motor`, and `drive_encoder`, respectively.
   Assigned parts should change color and show the same information in VR.
5. Select **Download mapping**. Put the downloaded `component-map.json` in
   `frontend/public/models/`, replacing the supplied file. Commit your model,
   resources, and map in your team's copy of the project. Run `./run build`
   before `./run serve` or testing the built app on Quest.

Model viewing and selection work without assignments. Diagnostic highlighting
needs this one-time mapping because a CAD export does not reliably identify
which motor or sensor performs each physical role. Unmapped components stay
visible in the dashboard's notice. Diagnostics are always simulated in this version.

Assignments apply immediately to the desktop and VR scene and survive reloads in
the same browser. Browser preferences are scoped to the model URL and named
hierarchy. Downloading the mapping makes it portable to another computer or
Quest. **Restore file mapping** removes the browser override and reloads the
configuration already fetched from the project. Reload the page after editing
that file, then restore it if an old browser override is present.

Leave `VITE_MODEL_URL` empty for discovery. If several exports are present, the
viewer asks you to keep one or set an explicit URL in `.env`, for example
`VITE_MODEL_URL=/models/robot/My%20Robot.glb`. It will not silently choose the
supplied robot over yours. Discovery runs on each development request and is
recorded in the production build, so rebuild after replacing a model.

### Original model compatibility

There is no preprocessing step. A-Frame loads the supplied glTF 2.0 or GLB
directly. Draco, Meshopt, KTX2/Basis decoders and VR text resources are served
locally. Their preparation script copies decoder software; it does not read or
change robot models. Binary buffers, textures, original node names, and glTF
metadata remain attached to the source model.

Set `VITE_CAD_BATCHING=false` in `.env` and restart Vite when investigating a
rendering incompatibility. This selects the original per-face rendering path.
Static compatible faces can use the faster path automatically; skinned or animated
models, transparent faces, special attribute layouts, and transformed faces stay
on their original path. A mapping to a single face also falls back for that part
while its appearance differs from the surrounding faces.

`VITE_MODEL_MODE=auto` loads CAD when present and uses the selectable placeholder
when missing. A corrupt CAD file or missing buffer produces a visible error
with Retry CAD and Use demo robot actions. `cad` requires the configured model;
`placeholder` skips it. The model switch also works while diagnostics are active.

## Map logical components to CAD parts

Use Team component setup to assign parts and download the mapping, or edit
`frontend/public/models/component-map.json` directly, separately from rendering code.
Each logical ID has a display name, description, subsystem, CAD paths,
placeholder paths, and an explicit mapping note. Mapping a parent path selects
all of its descendant meshes; listing several paths selects several parts.

```json
{
  "id": "intake_motor",
  "name": "Intake motor",
  "subsystem": "Intake",
  "description": "Motor assigned to the intake demonstration.",
  "cad_paths": ["Root/Combined%20Assembly/My%20Intake/My%20Motor"],
  "placeholder_paths": ["Demo%20robot/Intake/Intake%20motor"],
  "mapping_note": "Confirm the physical role and telemetry device ID with the team."
}
```

1. Search the CAD hierarchy for a known motor, controller, or assembly.
2. Select a named CAD node and copy its path from the inspector. Prefer the
   original named part or assembly over a generated primitive such as
   `mesh..._1`. Path segments URL-encode characters including slashes.
3. Put its path in `cad_paths`. Exact paths and descendants match, not arbitrary
   name substrings or global mesh indices.
4. Reload the page to load the updated mapping, then select the logical component
   and activate its scenario. Rebuild for the FastAPI-served application.

Repeated sibling names have local `[1]`, `[2]` occurrence suffixes. Unnamed nodes
remain inspectable. Rename ambiguous nodes in CAD for more durable mappings;
reordering duplicates or renaming nodes requires remapping. The hierarchy browser
shows at most 200 matching nodes at a time; search to reach any of the full set.

The supplied mappings are **demo assignments**. The named NEO 2.0 motor is assigned
to `intake_motor`, Venom assemblies to drive motors, and an explicitly named
encoder rear cover to `drive_encoder`. Export names do not prove subsystem roles
or front-left/front-right orientation. Confirm these with your team before
connecting real telemetry. Unmapped logical components produce a visible notice.
Use `model_rotation_degrees` to correct a CAD export's coordinate orientation.

## Architecture and files

React owns the diagnostic report, selection, connection state, and dashboard.
One `RobotSceneController` owns a persistent A-Frame scene. It indexes the loaded
model once, resolves mappings, caches mesh references, clones materials only
when highlighted, and restores original material references on clear. Mouse
raycasting and A-Frame controller events select the actual intersected nested
mesh. All runtime Three.js objects come from `AFRAME.THREE`.

FastAPI validates requests and reports with Pydantic, exposes demo scenarios, and
serves the production bundle. There are no WebSockets. The future `LogAnalyzer`
protocol returns the existing report format from an operator-configured
directory. It performs no log access today.

```text
backend/app/
  main.py                       API and production static serving
  models.py                     Pydantic diagnostic contract
  routes/diagnostics.py         Health, report, and demo endpoints
  services/demo_diagnostics.py   Thread-safe process-local demo reports
  services/log_analyzer.py       Future local-analysis integration contract
backend/tests/test_api.py
frontend/src/
  components/                   Dashboard, viewer, diagnostics, inspector
  aframe/                       Scene controller, orbit, mapping, VR panels
    cad/                        Original CAD metadata and temporary part render buffers
    vr/                         Grip manipulation without headset locomotion
  services/                     Validated API requests and shared React state
  types/                        Diagnostic and mapping schemas
frontend/public/models/         Original team exports and mapping configuration
frontend/public/vendor/         Local decoder and VR font resources
frontend/scripts/               Local decoder preparation; no model conversion
frontend/tooling/modelCatalog.ts Automatic model discovery for Vite and builds
frontend/tests/                 Contract, mapping, and error-path fixture
docs/                           Browser verification and Quest procedure
run                             Simple setup, development, build, serve, and test commands
pyproject.toml, uv.lock          Python dependency configuration
frontend/package-lock.json      Locked frontend dependencies
```

The stack is React 19, TypeScript, Vite 8, Tailwind CSS 4, npm-installed A-Frame
1.8, FastAPI, Pydantic 2, Uvicorn, and Pytest. No Unity, C#, React Three Fiber,
React Three XR, or `aframe-react` is used.

## API contract

| Endpoint | Behavior |
| --- | --- |
| `GET /api/health` | Backend health, version, and current demo mode |
| `GET /api/diagnostics` | Current structured report |
| `GET /api/demo/scenarios` | Available simulated scenarios |
| `POST /api/demo/scenario` | Activate `{ "scenario_id": "motor_disconnect" }` |
| `POST /api/demo/reset` | Return to the healthy scenario |

Scenario IDs are `healthy`, `motor_disconnect`, `drivetrain_issue`, and
`sensor_failure`. Unknown IDs return 404 without changing the report. Invalid
request bodies return 422. API responses disable caching.

Every finding has `id`, `component_id`, `severity`, `title`, `description`,
`timestamp_seconds`, `evidence`, `recommended_checks`, and `source`. Severity is
`info`, `warning`, or `critical`. Source is `demo` today; `robot_analysis` is
reserved for future analysis. Relative timestamps refer to the simulated log;
`generated_at` is the UTC report-generation timestamp.

```bash
curl http://localhost:8000/api/diagnostics
curl -X POST http://localhost:8000/api/demo/scenario \
  -H 'Content-Type: application/json' \
  -d '{"scenario_id":"motor_disconnect"}'
curl -X POST http://localhost:8000/api/demo/reset
```

## Tests

```bash
./run test
./run build
```

[Desktop verification](docs/testing.md) records the browser checks. Pytest covers
health, scenarios, report validation, reset, invalid requests, mapped IDs, and
production asset serving. Vitest covers named paths, repeated names, multiple
meshes, overlapping mappings, team model discovery, saved assignments, exact
render geometry, visibility filters, grip manipulation, and diagnostic severity.
The tests do not require the supplied robot CAD to remain installed.

To reproduce the missing-buffer error with the included development fixture:

```bash
cd frontend
VITE_MODEL_MODE=cad VITE_MODEL_URL=/tests/fixtures/missing-buffer.gltf npm run dev -- --port 5174
```

Open http://localhost:5174 and verify the visible error, then Use demo robot.
This fixture intentionally points at a nonexistent buffer and is not included
in the production assets.

## Performance and next work

The environment uses simple lights, no shadows or post-processing, and cached
mesh references. Controller raycasters are disabled outside VR. Highlights
update on actions and diagnostic changes, not on every animation frame. Replaced
models, highlight materials, outlines, textures, and renderer resources are
disposed.

The original model still contains 3.1 million triangles. Runtime buffers reduce
draw calls without removing triangles. Isolating a component or hiding obstructing
parts reduces the current view's work and preserves the source CAD. Balanced
rendering lowers pixel cost and uses fixed foveation in VR; the renderer requests
the lower supported headset refresh-rate profile. The 72 FPS target needs a
physical Quest 2 measurement, including missed frames and controller latency.
The on-screen render-loop FPS is an estimate, not a compositor measurement.

Arbitrarily large CAD exports can exceed headset memory or rendering limits.
The app reports real loading failures and provides inspection filters and a
selectable demo robot. It does not silently substitute a simplified robot.
See [the CAD and VR design notes](docs/cad-and-vr-design.md) for the implementation
decisions, remaining limits, and next improvements to validate on hardware.

Next, verify both controllers and performance on a physical Quest 2, confirm the
CAD assignments with the team, then implement configured-directory `.wpilog`
and AdvantageKit reading with deterministic evidence-based rules. Add optional
AI explanations only after those rules work. AI must use valid logical IDs and
must not invent telemetry. No external analysis service or API key is required
by this version.
