import AxeBuilder from '@axe-core/playwright';
import type { Entity, Scene } from 'aframe';
import { expect, ready, renderMemory, settledCamera, test } from './browser';
import { installModel, resetModels } from './models';

test.beforeEach(async ({ request }) => {
  await resetModels();
  expect((await request.post('/api/demo/reset')).ok()).toBe(true);
});

test('shape highlights follow the part and camera, with reversible part-only viewing and bounded resources', async ({ page }) => {
  await installModel({ primitives: 4 });
  await page.goto('/?view=logs'); await ready(page, 'cad');
  const originals = await page.evaluateHandle(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    if (!root) throw new Error('No CAD');
    return root.children.flatMap(node => node.children.length ? node.children : [node])
      .filter(object => object instanceof AFRAME.THREE.Mesh)
      .map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material, parent: mesh.parent }));
  });
  await page.getByRole('tab', { name: 'CAD hierarchy', exact: true }).click();
  const part = page.getByRole('tabpanel').getByRole('button', { name: /Motor \/ housing/ });
  await part.click();
  await page.locator('a-scene canvas').scrollIntoViewIfNeeded();
  await expect(page.locator('.part-location-label')).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const label = document.querySelector('.part-location-label')?.getBoundingClientRect();
    const pin = document.querySelector('.part-location-pin')?.getBoundingClientRect();
    return Boolean(label && pin && label.bottom < pin.top - 40);
  })).toBe(true);
  await expect(page.locator('.part-location-label')).toHaveText('Motor / housing');
  expect(await page.evaluate(() => {
    const scene = document.querySelector<Scene>('a-scene');
    const overlay = scene?.object3D.getObjectByName('Debrief selected part');
    return overlay?.children.map(object => ({ name: object.name, pickable: object instanceof AFRAME.THREE.Mesh
      ? object.material instanceof AFRAME.THREE.MeshBasicMaterial && object.material.depthTest : false }));
  })).toEqual([
    { name: 'Selected part see-through surface', pickable: false },
    { name: 'Selected part shape edges', pickable: false },
  ]);
  const marker = page.locator('.part-location-pin');
  const position = await marker.getAttribute('style');
  await page.getByRole('button', { name: 'Front', exact: true }).click();
  await expect(marker).not.toHaveAttribute('style', position ?? '');
  const context = await settledCamera(page);
  await page.getByRole('radio', { name: 'Part only', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Part only', exact: true })).toBeChecked();
  await expect(page.locator('.part-location-label')).toBeVisible();
  expect(await page.evaluate(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    let visible = 0; root?.traverse(object => { if (object instanceof AFRAME.THREE.Mesh && object.visible) visible++; });
    return visible;
  })).toBe(1);
  expect(await settledCamera(page)).not.toEqual(context);
  await page.getByRole('radio', { name: 'Whole robot', exact: true }).click();
  const restored = await settledCamera(page);
  context.forEach((value, index) => expect(restored[index]).toBeCloseTo(value, 2));
  await page.getByRole('radio', { name: 'Part only', exact: true }).click();
  const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(scan.violations).toEqual([]);
  await page.getByRole('button', { name: 'Clear component selection', exact: true }).click();
  await expect(page.locator('.part-selection-bar')).toHaveCount(0);
  const initial = await renderMemory(page);
  for (let i = 0; i < 6; i++) {
    await part.click();
    await page.getByRole('radio', { name: 'Part only', exact: true }).click();
    await page.getByRole('radio', { name: 'Whole robot', exact: true }).click();
    await page.getByRole('button', { name: 'Clear component selection', exact: true }).click();
  }
  expect(await renderMemory(page)).toEqual(initial);
  expect(await originals.evaluate(entries => entries.every(({ mesh, geometry, material, parent }) =>
    mesh.geometry === geometry && mesh.material === material && mesh.parent === parent))).toBe(true);
});

test('instanced CAD selection stays complete with narrow layouts, keyboard controls, and reduced motion', async ({ page }) => {
  const name = 'IntakeControllerWithAnUnusuallyLongUnbrokenAssemblyName_'.repeat(3);
  await installModel({ format: 'glb', instanced: true, motorName: name });
  await page.setViewportSize({ width: 320, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?view=logs'); await ready(page, 'cad');
  await page.getByRole('tab', { name: 'CAD hierarchy', exact: true }).click();
  await page.getByRole('tabpanel').getByRole('button', { name: new RegExp(name) }).click();
  const whole = page.getByRole('radio', { name: 'Whole robot', exact: true });
  await whole.focus(); await page.keyboard.press('ArrowRight');
  const part = page.getByRole('radio', { name: 'Part only', exact: true });
  await expect(part).toBeFocused(); await page.keyboard.press('Space');
  await expect(part).toBeChecked();
  expect(await page.evaluate(() => {
    const overlay = document.querySelector<Scene>('a-scene')?.object3D.getObjectByName('Debrief selected part');
    const ghost = overlay?.children[0];
    return ghost instanceof AFRAME.THREE.InstancedMesh ? ghost.count : 0;
  })).toBe(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(scan.violations).toEqual([]);
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
  await expect(whole).toBeChecked();
  const canvas = page.locator('a-scene canvas'); await canvas.focus(); await page.keyboard.press('Escape');
  await expect(page.locator('.part-location-label')).toHaveCount(0);
});

test('orbit gestures do not select parts and desktop controls yield to the scene VR state', async ({ page }) => {
  await installModel(); await page.goto('/?view=logs'); await ready(page, 'cad');
  const canvas = page.locator('a-scene canvas'); await canvas.scrollIntoViewIfNeeded();
  const bounds = await canvas.boundingBox(); if (!bounds) throw new Error('No canvas');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width / 2 + 80, bounds.y + bounds.height / 2 + 30, { steps: 8 });
  await page.mouse.up(); await expect(page.locator('.part-selection-bar')).toHaveCount(0);
  await page.evaluate(() => {
    const scene = document.querySelector<Scene>('a-scene'); if (!scene) throw new Error('No scene');
    scene.addState('vr-mode'); scene.emit('enter-vr', {}, false);
    for (let frame = 0; frame < 10; frame++) scene.emit('robo-frame', { delta: 1 / 60 }, false);
  });
  const cameraPose = () => page.evaluate(() => {
    const camera = document.querySelector<Scene>('a-scene')?.camera;
    return camera?.parent?.position.toArray();
  });
  expect(await cameraPose()).toEqual([0, 0, 0]);
  await page.getByRole('tab', { name: 'CAD hierarchy', exact: true }).click();
  await page.getByRole('tabpanel').getByRole('button', { name: /Motor \/ housing/ }).click();
  await expect(page.locator('.part-location-label')).toBeHidden();
  await page.getByRole('radio', { name: 'Part only', exact: true }).click();
  expect(await cameraPose()).toEqual([0, 0, 0]);
  await page.evaluate(() => {
    const scene = document.querySelector<Scene>('a-scene'); if (!scene) throw new Error('No scene');
    scene.removeState('vr-mode'); scene.emit('exit-vr', {}, false);
  });
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
  expect(await cameraPose()).not.toEqual([0, 0, 0]);
  await expect(page.locator('.part-location-label')).toBeVisible();
});
