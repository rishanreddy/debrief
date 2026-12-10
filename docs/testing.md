# Verification record

## Current original CAD implementation, October 14, 2026

The model conversion workflow and derived runtime sample have been removed.
The active file is the unchanged original Onshape export. Its SHA-256 matches
the backup at `assets/source/robot.onshape.gltf`:

`becbe69ca71e7612715a76fa3a992416fcb02f3bcd069ab7ed89557aefdf51e1`

The source is 196,869,174 bytes. Browser discovery confirmed 1,291 original CAD
nodes, 628 geometric parts, and 70,446 instantiated source meshes. Their original
3,113,904 triangles match the sum of the active render geometry. The renderer
prepared 742 temporary per-part buffers while retaining source objects and
falling back for other faces. All six supplied component mappings resolve.

Current checks cover 18 backend tests and 25 frontend tests, TypeScript, Ruff,
and the production build. New tests check exact vertex/index preservation,
separate CAD nodes, pick-to-source mapping, per-face fallback, visibility,
compatibility mode, two-controller manipulation, and scoping one robot's
orientation/mapping away from a different hierarchy.

The running A-Frame application was checked with its original CAD and API:

- Motor disconnect highlighted 13 visible render meshes associated with 440
  original motor faces. Other source material references stayed unchanged.
- One full fault view needed about 878 draws; the isolated intake view needed
  17 draws and 10,392 triangles including the workspace. Hiding that selection
  left only the workspace. Show all restored the complete robot.
- Clearing the fault and selection restored every captured material reference,
  including source faces and temporary render buffers.
- A real Three.js ray through the cached CAD targets selected the intake's
  original named CAD node and logical component, rather than a root assembly.
- VR Overview, Checks, and Evidence exposed the same report and troubleshooting
  steps. The pages were exercised through in-scene actions.
- Synthetic left/right controller events exercised grip movement, two-grip
  scaling, Y reset, B restore, and exit cleanup. Rays disabled on exit. Model
  movement did not alter the simulated headset camera.
- CAD orientation controls corrected this export without modifying its bytes.
  The corrected model was visually inspected. Team overrides remain outside CAD.
- A second original glTF with a relative external binary buffer, spaces in its
  paths, and a different hierarchy loaded without conversion. It began with
  neutral orientation and zero CAD assignments. Assigning its part to the intake
  role enabled the red motor demonstration; clearing restored its exact original
  material reference. The temporary fixture and test server were removed.

The collaborative preview did not schedule animation frames while its surface
was hidden. Individual scene renders were invoked to inspect WebGL output and
draw counts. No FPS measurement is claimed from that preview. Physical Quest 2
tracking, panel legibility, compositor timing, and memory remain unverified.
Use `quest-test.md` for that test.

The earlier records below describe previous revisions, including the retired
derived sample. They are historical rather than the current model counts.

Verified on macOS on October 13, 2026, using Python 3.12.12, Node 22.22.1,
and the T3 Code collaborative browser. Findings in these checks were all demo
data. No physical Quest 2 or immersive WebXR session was available.

## Automated checks

| Check | Result |
| --- | --- |
| `uv sync --locked` | Passed |
| `npm ci --prefix frontend` including local asset preparation | Passed |
| `uv run pytest -q` | 18 passed |
| `uv run ruff check backend` | Passed |
| `uv run ruff format --check backend` | Passed |
| `npm run test --prefix frontend` | 16 passed after the October 14 update |
| `npm run typecheck --prefix frontend` | Passed through the build command |
| `npm run build --prefix frontend` | Passed |

Backend tests cover health, all demo scenarios, reset, replacement of scenarios,
invalid IDs, invalid request bodies, report severity/source/ID validation,
component IDs, production serving, missing assets, path traversal, and empty
optional asset-directory settings. Empty settings use the defaults and do not
serve the working directory.

Frontend tests cover hierarchy names and URL encoding, duplicate sibling names,
path segment boundaries, overlapping mappings, multiple meshes per component,
duplicate component IDs, team model discovery, browser mapping preferences,
severity priority, and the diagnostic contract.

## Team setup checks on October 14, 2026

The repository launcher was exercised with `./run backend`, `./run frontend`,
`./run build`, `./run serve`, and `./run test`. The latter passed 18 backend tests,
16 frontend tests, Ruff checks, and TypeScript checks. The production build passed.

A separate temporary GLB with three independently named meshes was installed at
`robot/Team 999 export/Competition Robot.glb`. The supplied robot was backed up
and restored after the checks. These checks passed in the running browser:

- Vite discovered the GLB with spaces in both its directory and filename.
- The new model loaded, centered, and scaled, with all six supplied roles
  initially unmapped. CAD hierarchy selection worked.
- Assigning its motor to `intake_motor` immediately updated the cached mapping.
  Motor disconnect highlighted only that mesh red and populated the VR text.
- The assignment survived a page reload and remained scoped to that model.
- Download mapping produced valid `component-map.json` with the assignments.
- Building with that model and downloaded map, then using `./run serve`, loaded
  the assigned part in the production page without any browser mapping override.
  The motor scenario highlighted it and updated the in-scene diagnostic panel.
- In-scene Clear faults returned a healthy report, cleared selection, and restored
  the exact original material references for all three meshes.
- Two exports produced an actionable ambiguity error. An empty model directory
  produced a clear notice and the functional 30-mesh placeholder.
- Mapping controls and long hierarchy paths caused no horizontal overflow at 390px.
- The supplied CAD mapping could be restored from the project file after editing
  assignments in the browser.

These were browser and scene-interface checks. Physical Quest 2 testing remains
unverified. The production bundle was rebuilt with the supplied robot afterwards.

## Desktop browser checks

The running React application used the actual API, actual A-Frame renderer, and
supplied CAD. Browser PointerEvents and WheelEvents exercised orbit and mouse
selection. DOM button events exercised the dashboard. Actual Three.js raycasts
identified the expected nested mesh; its hierarchy path matched the inspector.

| Behavior | Result |
| --- | --- |
| Actual Onshape glTF plus external binary and local Draco decoder | Loaded |
| Centering and proportional normalization | Maximum dimension 2.1 scene meters |
| Runtime mesh and hierarchy discovery | 814 meshes, 1,570 runtime nodes |
| All six logical mappings | Resolved |
| Drag to orbit, wheel zoom, camera reset | Passed |
| Desktop ray selection of a nested CAD mesh | Passed |
| Named hierarchy browsing and search | Passed; NEO 2.0 search found both CAD nodes |
| Selected intake motor | Seven meshes cyan |
| Motor disconnect | Seven mapped meshes red; critical report and matching checks |
| Drivetrain issue | Twelve assigned drive-motor meshes amber |
| Sensor failure | Exactly one named encoder rear-cover mesh amber |
| Unrelated meshes sharing materials | Original references unchanged |
| Clear selection and clear faults | Original material references restored |
| Choose a finding | Correct component selected and desktop camera focused |
| Missing glTF in auto mode | Notice and functional placeholder |
| Missing external binary | Explicit filename error; demo fallback works |
| Missing texture | Explicit filename error; incomplete model rejected |
| Placeholder demonstration | 30 meshes; motor fault and clear work |
| FastAPI production frontend at `http://localhost:8000` | CAD, API, motor fault, VR text, and reset passed |
| 390px viewport | No horizontal overflow; matching canvas size; simulation label visible |
| Browser errors during production interactions | No error or unhandled rejection observed |

The regular desktop viewport was 1280px wide. Full-page screenshot capture was
unavailable in this T3 session; the rendered 3D canvas and DOM/scene state were
inspected. A later 1024px resize check could not finish after the browser
automation host disconnected. This is not a physical Quest Browser verification.

## In-scene interface checks

The following checks used A-Frame events inside the desktop scene. They verify
the implemented scene interface and shared state, not tracked headset hardware.

- Both controller entities are configured. Raycasting enables on enter and
  disables on exit, so desktop inspection does not run controller raycasts.
- A-Frame selection events forward the actual nested intersection mesh to the
  component inspector.
- VR text meshes load their local font atlas and show the same component,
  severity, description, relative timestamp, and checks as the desktop report.
- In-scene scenario activation updates the desktop and in-scene diagnostic text.
- In-scene finding selection chooses the matching logical component.
- In-scene clear restores normal materials and a healthy demo report.
- Rotate, resize, reposition, and reset buttons update and reset the robot.

## HTTPS check

Vite was started with a temporary local certificate and its configured key.
`curl --cacert` verified TLS for the API proxy and CAD asset; both returned 200.
The temporary key and certificate were removed afterwards. No browser security
setting or system trust store was changed. This verifies the HTTPS server
configuration, not certificate trust or WebXR on a Quest.

## Remaining physical checks

Follow [quest-test.md](quest-test.md). Entering an actual immersive session,
tracked left and right controller triggers, headset floor height, text legibility,
normal headset exit, comfort, and Quest frame rate remain unverified. The 72 FPS
target has not been measured. One desktop view reported roughly 816 draw calls
and 3.1 million triangles, so further CAD detail reduction may be necessary.

The provided CAD component roles are demonstration assignments. Confirm them with
the team before connecting real telemetry. Real log parsing and AI analysis are
intentionally outside this implementation.
