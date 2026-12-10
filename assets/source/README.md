# Original CAD export

The original `Combined Assembly.gltf` is preserved locally as `robot.onshape.gltf`.
It is about 188 MB and is excluded from Git to avoid hosting file-size limits.
Back up or distribute it separately. An identical copy is loaded directly from
`frontend/public/models/robot/robot.onshape.gltf`. Neither copy is converted,
decimated, welded, or re-exported by the application.

The earlier derived export and conversion script have been removed from the
active application. Rendering can use temporary buffers inside individual CAD
parts while retaining the source objects and all triangles. Unsupported layouts
use their original rendering path. This requires no preprocessing by another team.
