# Original CAD and Quest inspection

## Input contract

Teams supply a glTF 2.0 or GLB export. The application loads that file through
A-Frame's `gltf-model`, with its relative buffers and textures. It does not run a
conversion, simplification, welding, compression, or re-export command. Native
Onshape documents, STEP, and other CAD formats still need a glTF export from the
team's CAD tool.

The provided original export is loaded unchanged. Its source and served copy
have the same SHA-256. The earlier derived sample is no longer the application
model. Large source assets are kept outside Git by default for this supplied
export; teams choose how to distribute their own files.

The supplied robot needs a -90° X rotation for upright display. That correction
is in the component map, scoped to the named hierarchy. A different hierarchy
starts with neutral orientation and unmapped CAD roles. Team setup can rotate
the display on any axis and save the correction without changing the source.
Downloaded maps carry the hierarchy key; a filename change alone does not
invalidate the map. Teams still confirm physical roles and telemetry IDs.

## Rendering and selection

The original Three.js scene graph is indexed once. glTF loader associations
distinguish CAD nodes from render faces, including unnamed nodes. Mapping uses
the original named hierarchy. A motor can still map to several original parts.

The renderer can copy compatible float attributes and indices into temporary
buffers inside one CAD node. Every triangle, normal, and vertex attribute is
retained. It keeps the original nodes, geometry buffers, materials, transforms,
and metadata. It does not join different CAD parts. A ray hit on a render buffer
resolves to its original CAD node. Original objects are restored when the render
layer is disposed.

Opaque static faces with the same material and layout can share a draw. Animated
or skinned geometry, transparent surfaces, special attributes, transformed
faces, and separate CAD mesh nodes keep their original render path. Mixed
per-face highlighting or visibility temporarily uses original faces for that
part. `VITE_CAD_BATCHING=false` provides a compatibility path without changing
the input. The original source remains the reference in both paths.

Desktop and controller rays use cached visible render targets. They do not
traverse every source face for each pointer update. Isolate, Hide, and Show all
change the view only. Selecting a fault reveals its mapped surfaces, including
when another component was isolated.

## Quest interactions implemented

- Either controller ray and trigger select the actual CAD part.
- One grip moves the model. Two grips resize it uniformly and turn it around
  the grip midpoint. Releasing one grip continues movement without a jump.
- Model size and placement have bounds. Controller manipulation never moves the
  headset camera. Releasing tracking or leaving VR cancels grip tracking.
- Y resets the workspace; B restores hidden parts. A places the diagnostic and
  model panels ahead of the current headset pose, including for seated use.
- Large in-scene buttons also rotate, resize, reposition, isolate, and hide parts.
- Overview, Checks, and Evidence split the diagnostic text into readable pages.
  Scenario buttons live on the model panel so they do not crowd the finding.
- The scene retains its panels and buttons when only selection or report text
  changes. Balanced and Detail change resolution/foveation, not CAD geometry.

These interactions are implemented and have software tests. A physical Quest 2
test remains required for controller tracking, legibility, comfort, and latency.

## Performance measurements and limits

The original supplied model has 70,446 instantiated source meshes, 1,291 CAD
nodes, 628 geometric parts, and 3,113,904 triangles. Rendering buffers preserve
that triangle count. They reduce draw calls but do not reduce triangle cost or
the memory needed to decode the original file. Large files also take time to
transfer to the headset.

The dashboard and VR panel report render-loop FPS, draw calls, and triangles.
These counters help compare views. They do not establish headset compositor
frame rate or prove 72 FPS. Inspect browser/Quest frame timing on the headset.
An export can exceed Quest 2 memory even when its desktop rendering is usable.

## Next improvements, in order

1. Run the physical procedure in `quest-test.md` with the original robot. Record
   load time, peak memory, missed frames, draw calls, and controller latency.
   Compare full robot and isolated motor views in both rendering quality modes.
2. Use that evidence to choose further work. If selection is slow, add a cached
   spatial index over parts or a triangle BVH that preserves the source geometry.
   If rasterization is slow, tune resolution/foveation and view filtering. If
   scene transforms dominate, separate the source reference graph from the
   visible render graph while retaining exact source-to-part selection.
3. Add optional controller haptics and hover labels after checking actual input
   support and ensuring feedback remains useful on densely packed parts.
4. Add a small configurable team profile for component roles, telemetry IDs, and
   saved inspection views. Validate all diagnostic IDs against that profile.
5. Add optional hand tracking only after the controller workflow is verified.
   Pinching small CAD parts needs a selection method that tolerates tracking
   uncertainty. Controllers remain the precision input option.
6. Implement configured-directory log parsing and evidence-based diagnostics.
   Keep observed telemetry distinct from suspected physical causes. AI stays
   optional and comes after those rules work.

References: [A-Frame glTF loading](https://aframe.io/docs/1.8.0/components/gltf-model.html),
[renderer settings](https://aframe.io/docs/1.7.0/components/renderer.html), and
[Meta Touch controller events](https://aframe.io/docs/1.7.0/components/meta-touch-controls.html).
