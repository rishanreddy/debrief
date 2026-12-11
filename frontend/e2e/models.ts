import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { BoxGeometry } from 'three';
import { componentMapSchema } from '../src/types/viewer';

const configuredDirectory = process.env.DEBRIEF_E2E_MODELS_DIR;
if (!configuredDirectory) throw new Error('Run the browser tests through the Playwright configuration.');
export const modelsDirectory = configuredDirectory;
export const robotDirectory = join(modelsDirectory, 'robot');

export async function resetModels(): Promise<void> {
  const reset = await fetch('http://127.0.0.1:8765/api/v1/model-assets/current', { method: 'DELETE' });
  if (!reset.ok) throw new Error('The isolated app could not reset its CAD selection.');
  await rm(robotDirectory, { recursive: true, force: true });
  await mkdir(robotDirectory);
  const source: unknown = JSON.parse(await readFile(resolve(import.meta.dirname, '../public/models/component-map.json'), 'utf8'));
  const map = componentMapSchema.parse(source);
  await writeFile(join(modelsDirectory, 'component-map.json'), JSON.stringify({
    ...map, cad_hierarchy_key: undefined, model_rotation_degrees: [0, 0, 0],
    components: map.components.map(component => ({ ...component, cad_paths: [] })),
  }));
}

export async function installBrokenModel(name: 'missing-buffer' | 'missing-texture'): Promise<void> {
  await copyFile(resolve(import.meta.dirname, `../tests/fixtures/${name}.gltf`), join(robotDirectory, 'Robot.gltf'));
}

function packGlb(gltf: object, data: Buffer): Buffer {
  const json = Buffer.from(JSON.stringify(gltf));
  const jsonChunk = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const binaryChunk = Buffer.concat([data, Buffer.alloc((4 - data.length % 4) % 4)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binaryChunk.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0); jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binaryHeader = Buffer.alloc(8);
  binaryHeader.writeUInt32LE(binaryChunk.length, 0); binaryHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonChunk, binaryHeader, binaryChunk]);
}

// These are original, redistributable test exports generated from a unit cube.
// No test reads, rewrites, converts, or simplifies the team's CAD export.
export async function installModel({
  format = 'gltf', motorName = 'Motor / housing', instanced = false, primitives = 1,
}: { format?: 'gltf' | 'glb'; motorName?: string; instanced?: boolean; primitives?: number } = {}): Promise<string> {
  const geometry = new BoxGeometry(1, 1, 1);
  const positions = geometry.getAttribute('position');
  const normals = geometry.getAttribute('normal');
  const uv = geometry.getAttribute('uv');
  const indices = geometry.index;
  if (!indices) throw new Error('The box fixture needs indexed geometry.');
  const arrays = [positions.array, normals.array, uv.array, indices.array, new Float32Array([0, 0, 0, 1.4, 0, 0])];
  const bytes = arrays.map(array => Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  const data = Buffer.concat(bytes);
  let offset = 0;
  const bufferViews = bytes.map(buffer => {
    const view = { buffer: 0, byteOffset: offset, byteLength: buffer.length };
    offset += buffer.length;
    return view;
  });
  const exportPath = format === 'gltf' ? 'Team 123 #robot/Robot export.gltf' : 'Robot export.glb';
  const external = format === 'gltf';
  const gltf = {
    asset: { version: '2.0', generator: 'Debrief acceptance fixture' },
    scene: 0,
    scenes: [{ name: 'Team robot', extras: { cadName: 'Team robot' }, nodes: [0, 1] }],
    extensionsUsed: instanced ? ['EXT_mesh_gpu_instancing'] : [],
    nodes: [
      { name: motorName, extras: { cadName: motorName, teamPart: 'motor' }, mesh: 0, translation: [-0.8, 0, 0],
        ...(instanced ? { extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 4 } } } } : {}) },
      { name: 'Sensor', extras: { cadName: 'Sensor', teamPart: 'sensor' }, mesh: 1, translation: [0.8, 0, -0.2], scale: [0.6, 0.6, 0.6] },
    ],
    meshes: [
      { primitives: Array.from({ length: primitives }, () => ({ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 })) },
      { primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 1 }] },
    ],
    buffers: [{ byteLength: data.length, ...(external ? { uri: 'resources/Robot buffer.bin' } : {}) }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.count, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: normals.count, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: uv.count, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: indices.count, type: 'SCALAR' },
      { bufferView: 4, componentType: 5126, count: 2, type: 'VEC3' },
    ],
    materials: [
      { pbrMetallicRoughness: { baseColorFactor: [0.25, 0.5, 0.75, 1], ...(external ? { baseColorTexture: { index: 0 } } : {}) } },
      { alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.8, 0.5, 0.3, 0.6] } },
    ],
    ...(external ? { images: [{ uri: 'resources/Part texture.png' }], textures: [{ source: 0 }] } : {}),
  };
  const destination = join(robotDirectory, exportPath);
  await mkdir(dirname(destination), { recursive: true });
  if (external) {
    await mkdir(join(dirname(destination), 'resources'), { recursive: true });
    await writeFile(join(dirname(destination), 'resources/Robot buffer.bin'), data);
    await writeFile(join(dirname(destination), 'resources/Part texture.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64'));
    await writeFile(destination, JSON.stringify(gltf));
  } else {
    await writeFile(destination, packGlb(gltf, data));
  }
  geometry.dispose();
  return destination;
}

/** A grid of separate parts: more draw calls than Meta advises for Quest 2, with tiny triangle counts. */
export const CROWDED_PARTS = 156;
export async function installCrowdedModel(): Promise<string> {
  const geometry = new BoxGeometry(0.1, 0.1, 0.1);
  const indices = geometry.index;
  if (!indices) throw new Error('The box fixture needs indexed geometry.');
  const arrays = [geometry.getAttribute('position').array, geometry.getAttribute('normal').array, indices.array];
  const bytes = arrays.map(array => Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  const data = Buffer.concat(bytes);
  let offset = 0;
  const bufferViews = bytes.map(buffer => { const view = { buffer: 0, byteOffset: offset, byteLength: buffer.length }; offset += buffer.length; return view; });
  const nodes = Array.from({ length: CROWDED_PARTS }, (_, index) => ({
    name: `Part ${index}`, extras: { cadName: `Part ${index}` }, mesh: 0, translation: [(index % 12) * 0.2, Math.floor(index / 12) * 0.2, 0],
  }));
  const gltf = {
    asset: { version: '2.0', generator: 'Debrief acceptance fixture' }, scene: 0,
    scenes: [{ name: 'Crowded robot', extras: { cadName: 'Crowded robot' }, nodes: nodes.map((_, index) => index) }],
    nodes, meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.4, 0.6, 0.8, 1] } }],
    buffers: [{ byteLength: data.length }], bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count: geometry.getAttribute('position').count, type: 'VEC3', min: [-0.05, -0.05, -0.05], max: [0.05, 0.05, 0.05] },
      { bufferView: 1, componentType: 5126, count: geometry.getAttribute('normal').count, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: indices.count, type: 'SCALAR' },
    ],
  };
  const destination = join(robotDirectory, 'Crowded robot.glb');
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, packGlb(gltf, data));
  geometry.dispose();
  return destination;
}
