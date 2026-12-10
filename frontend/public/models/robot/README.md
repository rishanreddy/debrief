# Original robot export

Put one original glTF 2.0 `.gltf` or `.glb` export here, with all of its referenced
buffers and textures. Keep filenames and relative subdirectories intact.
RoboDiag discovers the export automatically. No conversion command is needed.

The supplied `robot.onshape.gltf` is an unchanged copy of the user's original
Onshape export. It is about 188 MiB and is ignored by Git. Keep a separate backup
or distribute it through your team's chosen large-file storage. A fresh clone
without a model uses the selectable demo robot until a team supplies its CAD.

The viewer preserves the original CAD hierarchy, geometry, and materials. It can
create temporary render buffers for compatible faces inside a CAD part to reduce
draw calls. The input file is never rewritten. `VITE_CAD_BATCHING=false` disables
that render optimization when investigating compatibility.
