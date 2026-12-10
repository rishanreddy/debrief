import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverRobotModel } from '../tooling/modelCatalog';

const directories: string[] = [];
function directory() {
  const path = mkdtempSync(join(tmpdir(), 'robodiag-model-'));
  directories.push(path); return path;
}
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('team model discovery', () => {
  it('discovers an arbitrary glTF filename inside its original resource directory', () => {
    const path = directory(); const exportFolder = join(path, 'Team 123 export');
    mkdirSync(exportFolder);
    writeFileSync(join(exportFolder, 'Competition Robot.gltf'), '{}');
    writeFileSync(join(exportFolder, 'geometry.bin'), 'buffer');
    writeFileSync(join(exportFolder, 'paint.png'), 'texture');
    expect(discoverRobotModel(path)).toEqual({ kind: 'ready', url: '/models/robot/Team%20123%20export/Competition%20Robot.gltf' });
  });
  it('supports a self-contained GLB without requiring environment settings', () => {
    const path = directory(); writeFileSync(join(path, 'Our Robot.GLB'), 'glTF');
    expect(discoverRobotModel(path)).toEqual({ kind: 'ready', url: '/models/robot/Our%20Robot.GLB' });
  });
  it('reports absent CAD for the selectable placeholder fallback', () => {
    const path = directory();
    expect(discoverRobotModel(path)).toEqual({ kind: 'missing' });
    expect(discoverRobotModel(join(path, 'not-created'))).toEqual({ kind: 'missing' });
  });
  it('reports ambiguity instead of silently showing the supplied robot over a team export', () => {
    const path = directory(); writeFileSync(join(path, 'robot.gltf'), '{}'); writeFileSync(join(path, 'new.glb'), 'glTF');
    expect(discoverRobotModel(path)).toEqual({ kind: 'ambiguous', candidates: ['/models/robot/new.glb', '/models/robot/robot.gltf'] });
  });
});
