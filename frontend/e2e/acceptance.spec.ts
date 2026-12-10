import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Entity, Scene } from 'aframe';
import type { BufferGeometry, Material, Texture } from 'three';
import { reportSchema } from '../src/types/diagnostics';
import { componentMapSchema } from '../src/types/viewer';
import { canvasPoint, captureMaterials, expect, ready, renderMemory, sceneText, settledCamera, test } from './browser';
import { installBrokenModel, installModel, modelsDirectory, resetModels, robotDirectory } from './models';

test.beforeEach(async ({ request }) => {
  await resetModels();
  expect((await request.post('/api/demo/reset')).ok()).toBe(true);
});

test('a clean installation supports real selection, keyboard controls, inspection, and all demo faults', async ({ page, request }) => {
  await page.goto('/?view=logs');
  await ready(page, 'placeholder');
  await expect(page.getByRole('status').filter({ hasText: 'No CAD model found' })).toBeVisible();
  await expect(page.getByText('30 selectable parts', { exact: true })).toBeVisible();
  const originals = await captureMaterials(page);

  for (const name of ['Motor disconnect', 'Drivetrain issue', 'Sensor failure']) {
    await page.getByRole('button', { name, exact: true }).click();
    const body: unknown = await (await request.get('/api/diagnostics')).json();
    const report = reportSchema.parse(body);
    const finding = report.findings[0];
    if (!finding) throw new Error('A fault scenario returned no findings.');
    await expect(page.getByRole('button', { name: new RegExp(finding.title) })).toBeVisible();
    for (const check of finding.recommended_checks) await expect(page.getByText(check, { exact: true })).toBeVisible();
    await expect.poll(() => sceneText(page)).toContain(finding.title);
    // The active location is the accent blue. Severity remains explicit in the finding.
    const color = '3b6ff5';
    expect(await originals.evaluate((entries, hex) => entries.some(({ mesh, material }) =>
      mesh.material !== material && (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).some(value =>
        value instanceof AFRAME.THREE.MeshStandardMaterial && value.color.getHexString() === hex)), color)).toBe(true);
    await page.getByRole('button', { name: 'Clear faults', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Start with a robot log' })).toBeVisible();
    await expect.poll(() => originals.evaluate(entries => entries.every(({ mesh, material }) => mesh.material === material))).toBe(true);
  }

  const point = await canvasPoint(page, 'Intake motor');
  await page.mouse.click(point.x, point.y);
  await expect(page.getByRole('heading', { name: 'Intake motor', exact: true })).toBeVisible();
  const canvas = page.locator('a-scene canvas');
  await canvas.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Explore the robot, part by part' })).toBeVisible();
  const cameraPosition = () => page.evaluate(() => {
    const scene = document.querySelector<Scene>('a-scene');
    return scene?.camera.getWorldPosition(new AFRAME.THREE.Vector3()).toArray();
  });
  const initial = await settledCamera(page);
  await page.keyboard.press('+');
  await expect.poll(cameraPosition).not.toEqual(initial);
  await settledCamera(page);
  await page.keyboard.press('r');
  // A slow software renderer can pause mid-glide, so wait for the camera to arrive, not just to stop.
  await expect.poll(async () => {
    const now = (await cameraPosition()) ?? [];
    return now.length === initial.length && now.every((value, index) => Math.abs(value - (initial[index] ?? NaN)) < 0.005);
  }, { message: 'Reset should return the camera to where it started', timeout: 10_000 }).toBe(true);

  await page.getByRole('button', { name: 'Intake motorIntake', exact: true }).click();
  await page.getByRole('button', { name: 'Isolate selection', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Isolate selection', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Hide selection', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    let visible = 0;
    root?.traverse(object => { if (object instanceof AFRAME.THREE.Mesh && object.visible) visible++; });
    return visible;
  })).toBe(0);
  await page.getByRole('button', { name: 'Show all', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Show all', exact: true })).toBeDisabled();
  await expect.poll(() => originals.evaluate(entries => entries.every(({ mesh, material }) => mesh.visible && mesh.material === material))).toBe(true);
});

test('an original glTF loads external resources and preserves portable role assignments', async ({ page }) => {
  const source = await installModel({ primitives: 4 });
  const sourceBytes = await readFile(source);
  await page.goto('/?view=logs');
  await ready(page, 'cad');
  await expect(page.getByText('2 selectable parts', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    const summary = { textured: false, transparent: false, proxies: 0, triangles: 0 };
    root?.traverse(object => {
      if (!(object instanceof AFRAME.THREE.Mesh)) return;
      if (object.name === 'Debrief temporary part render buffer') summary.proxies++;
      if (object.visible) summary.triangles += (object.geometry.index?.count ?? object.geometry.getAttribute('position').count) / 3;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (material instanceof AFRAME.THREE.MeshStandardMaterial) {
          summary.textured ||= material.map !== null;
          summary.transparent ||= material.transparent && material.opacity === 0.6;
        }
      }
    });
    return summary;
  })).toEqual({ textured: true, transparent: true, proxies: 1, triangles: 60 });

  const originals = await captureMaterials(page);
  const point = await canvasPoint(page, 'Motor / housing');
  await page.mouse.click(point.x, point.y);
  await expect(page.getByRole('heading', { name: 'Motor / housing', exact: true })).toBeVisible();
  await page.locator('summary').filter({ hasText: 'Team component setup' }).click();
  await page.getByRole('combobox', { name: 'Component role', exact: true }).selectOption('intake_motor');
  await page.getByRole('button', { name: 'Assign selected part', exact: true }).click();
  await expect(page.getByText('1 / 6 components mapped', { exact: true })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download mapping', exact: true }).click();
  const download = await downloadPromise;
  const path = await download.path();
  if (!path) throw new Error('The mapping download has no local artifact.');
  const downloaded: unknown = JSON.parse(await readFile(path, 'utf8'));
  const map = componentMapSchema.parse(downloaded);
  expect(map.components.find(component => component.id === 'intake_motor')?.cad_paths).toEqual(['Team%20robot/Motor%20%2F%20housing']);

  await page.getByRole('button', { name: 'Motor disconnect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Critical fault detected' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear faults', exact: true }).click();
  await expect.poll(() => originals.evaluate(entries => entries.every(({ mesh, material }) => mesh.material === material))).toBe(true);
  await page.reload();
  await ready(page, 'cad');
  await expect(page.getByText('1 / 6 components mapped', { exact: true })).toBeVisible();

  // The downloaded map also works in a fresh browser with no local preferences.
  await writeFile(join(modelsDirectory, 'component-map.json'), JSON.stringify(map));
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await ready(page, 'cad');
  await expect(page.getByText('1 / 6 components mapped', { exact: true })).toBeVisible();
  expect(await readFile(source)).toEqual(sourceBytes);
});

test('GLB instancing retains all instances and authored transparency', async ({ page }) => {
  await installModel({ format: 'glb', instanced: true });
  await page.goto('/?view=logs');
  await ready(page, 'cad');
  expect(await page.evaluate(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    const result = { instances: 0, transparent: false, proxies: 0 };
    root?.traverse(object => {
      if (object instanceof AFRAME.THREE.InstancedMesh) result.instances += object.count;
      if (!(object instanceof AFRAME.THREE.Mesh)) return;
      if (object.name === 'Debrief temporary part render buffer') result.proxies++;
      result.transparent ||= (Array.isArray(object.material) ? object.material : [object.material]).some(material => material.transparent && material.opacity === 0.6);
    });
    return result;
  })).toEqual({ instances: 2, transparent: true, proxies: 0 });
  const instances = await page.evaluateHandle(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    const state = { tracked: 0, disposed: 0 };
    root?.traverse(object => {
      if (!(object instanceof AFRAME.THREE.InstancedMesh)) return;
      state.tracked++;
      object.addEventListener('dispose', () => state.disposed++);
    });
    return state;
  });
  await page.getByRole('button', { name: 'Demo robot', exact: true }).click();
  await ready(page, 'placeholder');
  expect(await instances.evaluate(state => state.disposed === state.tracked)).toBe(true);
});

for (const resource of ['buffer', 'texture'] satisfies ('buffer' | 'texture')[]) {
  test(`a missing external ${resource} rejects incomplete CAD and allows demo recovery`, async ({ page }) => {
    await installBrokenModel(`missing-${resource}`);
    await page.goto('/?view=robot');
    const error = page.getByRole('alert').filter({ hasText: 'Model could not be loaded' });
    await expect(error).toBeVisible();
    await expect(error).toContainText(resource === 'buffer' ? 'intentionally-missing.bin' : 'intentionally-missing.png');
    await page.getByRole('button', { name: 'Use demo robot', exact: true }).click();
    await ready(page, 'placeholder');
    await page.getByRole('button', { name: 'Motor disconnect', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Critical fault detected' })).toBeVisible();
    await page.getByRole('button', { name: 'Clear faults', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Start with a robot log' })).toBeVisible();
  });
}

test('Retry CAD reloads a repaired export at the same URL without rebuilding or restarting', async ({ page }) => {
  await writeFile(join(robotDirectory, 'Robot export.glb'), '{broken');
  await page.goto('/?view=robot');
  await expect(page.getByRole('heading', { name: 'Model could not be loaded' })).toBeVisible();
  await installModel({ format: 'glb' });
  await page.getByRole('button', { name: 'Retry CAD', exact: true }).click();
  await ready(page, 'cad');
  await expect(page.getByText('2 selectable parts', { exact: true })).toBeVisible();
});

test('ambiguous exports require an explicit choice and recover when one remains', async ({ page }) => {
  await installModel({ format: 'glb' });
  await mkdir(join(robotDirectory, 'another'));
  await writeFile(join(robotDirectory, 'another/Robot.gltf'), '{}');
  await page.goto('/?view=robot');
  await expect(page.getByRole('alert').filter({ hasText: 'Found 2 CAD exports' })).toBeVisible();
  await rm(join(robotDirectory, 'another'), { recursive: true });
  await page.getByRole('button', { name: 'Retry CAD', exact: true }).click();
  await ready(page, 'cad');
});

test('replacing CAD at the same URL reloads its geometry without applying the previous robot mapping', async ({ page }) => {
  await installModel();
  await page.goto('/?view=logs');
  await ready(page, 'cad');
  await page.getByRole('tab', { name: 'CAD hierarchy', exact: true }).click();
  await page.getByRole('tabpanel').getByRole('button', { name: /Team robot/ }).click();
  await page.locator('summary').filter({ hasText: 'Team component setup' }).click();
  await page.getByRole('button', { name: 'Assign selected part', exact: true }).click();
  await page.getByRole('button', { name: 'Rotate X 90°', exact: true }).click();
  await expect(page.getByText('1 / 6 components mapped', { exact: true })).toBeVisible();
  await installModel({ motorName: 'Replacement motor' });
  await page.reload();
  await ready(page, 'cad');
  await expect(page.getByText('0 / 6 components mapped', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'CAD hierarchy', exact: true }).click();
  await expect(page.getByRole('button', { name: /Replacement motor/ })).toBeVisible();
  expect(await page.evaluate(() => document.querySelector<Entity>('.robot-interactable')?.object3D.rotation.x)).toBe(0);
});

test('repeated CAD and demo switches release resources and retain the active report', async ({ page }) => {
  await installModel({ primitives: 4 });
  await page.goto('/?view=logs');
  await ready(page, 'cad');
  const cachedCAD = () => page.evaluate(() => Object.keys(AFRAME.THREE.Cache.files).filter(key => key.includes('#debrief-cad-')));
  await expect.poll(cachedCAD).toEqual([]);
  const resources = await page.evaluateHandle(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    if (!root) throw new Error('No CAD to observe.');
    const tracked = new Set<BufferGeometry | Material | Texture>();
    const disposed = new Set<BufferGeometry | Material | Texture>();
    const bitmaps = new Set<ImageBitmap>();
    root.traverse(object => {
      if (!(object instanceof AFRAME.THREE.Mesh)) return;
      tracked.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        tracked.add(material);
        for (const value of Object.values(material)) {
          if (!(value instanceof AFRAME.THREE.Texture)) continue;
          tracked.add(value);
          const image: unknown = value.source.data;
          if (image instanceof ImageBitmap) bitmaps.add(image);
        }
      }
    });
    for (const resource of tracked) resource.addEventListener('dispose', () => disposed.add(resource));
    return { tracked, disposed, bitmaps };
  });
  await page.getByRole('button', { name: 'Demo robot', exact: true }).click();
  await ready(page, 'placeholder');
  expect(await resources.evaluate(({ tracked, disposed }) => disposed.size === tracked.size)).toBe(true);
  expect(await resources.evaluate(({ bitmaps }) => bitmaps.size)).toBeGreaterThan(0);
  expect(await resources.evaluate(({ bitmaps }) => [...bitmaps].every(bitmap => bitmap.width === 0 && bitmap.height === 0))).toBe(true);
  await page.getByRole('button', { name: 'Motor disconnect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Critical fault detected' })).toBeVisible();
  const baseline = await renderMemory(page);
  for (let replacement = 0; replacement < 4; replacement++) {
    await page.getByRole('button', { name: 'Robot CAD', exact: true }).click();
    await ready(page, 'cad');
    await expect.poll(cachedCAD).toEqual([]);
    expect(await page.evaluate(() => {
      const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
      let decoded = false;
      root?.traverse(object => {
        if (!(object instanceof AFRAME.THREE.Mesh)) return;
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          if (!(material instanceof AFRAME.THREE.MeshStandardMaterial) || !material.map) continue;
          const image: unknown = material.map.source.data;
          if (image instanceof ImageBitmap && image.width === 1 && image.height === 1) decoded = true;
        }
      });
      return decoded;
    })).toBe(true);
    await expect(page.getByRole('heading', { name: 'Critical fault detected' })).toBeVisible();
    await page.getByRole('button', { name: 'Demo robot', exact: true }).click();
    await ready(page, 'placeholder');
    const memory = await renderMemory(page);
    expect(memory.geometries).toBeLessThanOrEqual(baseline.geometries);
    expect(memory.textures).toBeLessThanOrEqual(baseline.textures);
    await expect.poll(() => sceneText(page)).toContain('CRITICAL');
  }
});

test('backend outages mark desktop and VR reports stale and normal polling recovers', async ({ page }) => {
  await page.goto('/?view=logs');
  await ready(page, 'placeholder');
  await page.getByRole('button', { name: 'Motor disconnect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Critical fault detected' })).toBeVisible();
  await page.route('**/api/**', route => route.abort('connectionrefused'));
  await expect(page.getByText('Backend offline', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('status').filter({ hasText: 'last received demo report' })).toBeVisible();
  await expect.poll(() => sceneText(page)).toContain('Any displayed report is stale');
  await page.unroute('**/api/**');
  await expect(page.getByText('Backend connected', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Critical fault detected' })).toBeVisible();
  await expect.poll(() => sceneText(page)).not.toContain('Any displayed report is stale');
});

test('a narrow browser keeps connection status and model controls usable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=logs');
  await ready(page, 'placeholder');
  await expect(page.getByText('Simulation mode', { exact: true })).toBeVisible();
  await expect(page.getByText('Backend connected', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Motor disconnect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Critical fault detected' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const canvas = await page.locator('a-scene canvas').boundingBox();
  expect(canvas?.width).toBeLessThanOrEqual(390);
});
