import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Serve Draco locally, including when the LAN has no internet.
const root = resolve(import.meta.dirname, '..');
await mkdir(resolve(root, 'public/vendor'), { recursive: true });
await cp(resolve(root, 'node_modules/three/examples/jsm/libs/draco/gltf'),
  resolve(root, 'public/vendor/draco'), { recursive: true });
await cp(resolve(root, 'node_modules/three/examples/jsm/libs/basis'),
  resolve(root, 'public/vendor/basis'), { recursive: true });
// A-Frame's loader expects a classic script exposing MeshoptDecoder globally.
// Use the decoder shipped with the same Three.js version, including its license.
const decoder = await readFile(resolve(root, 'node_modules/three/examples/jsm/libs/meshopt_decoder.module.js'), 'utf8');
const classic = decoder.replace(/export\s*\{\s*MeshoptDecoder\s*\};?\s*$/, 'window.MeshoptDecoder = MeshoptDecoder;\n');
if (classic === decoder) throw new Error('Meshopt decoder format changed; review the asset preparation script.');
await mkdir(resolve(root, 'public/vendor/meshopt'), { recursive: true });
await writeFile(resolve(root, 'public/vendor/meshopt/meshopt_decoder.js'), classic);
