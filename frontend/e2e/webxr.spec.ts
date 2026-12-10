import type { Entity, Scene } from 'aframe';
import type { Object3D } from 'three';
import { expect, ready, test } from './browser';
import { installModel, resetModels } from './models';
import { emulateQuest } from './quest';

test.beforeEach(async ({ page, request }) => {
  await resetModels();
  expect((await request.post('/api/demo/reset')).ok()).toBe(true);
  await emulateQuest(page, 'metaQuest3');
});

test('a Quest-class browser can enter immersive VR, see the diagnostic panel, and leave cleanly', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await installModel({ primitives: 4 });
  await page.goto('/?view=logs'); await ready(page, 'cad');

  const enter = page.getByRole('button', { name: 'Enter VR' });
  await expect(enter).toBeEnabled();
  await enter.click();
  await expect.poll(() => page.evaluate(() => document.querySelector<Scene>('a-scene')?.is('vr-mode'))).toBe(true);
  expect(await page.evaluate(() => document.querySelector<Scene>('a-scene')?.renderer.xr.isPresenting)).toBe(true);

  // The panel is shown only while presenting, and its Exit button is part of what a person sees.
  const panelVisible = () => page.evaluate(() => {
    const scene = document.querySelector<Scene>('a-scene');
    const exit = [...scene?.querySelectorAll<Entity>('[text]') ?? []]
      .find(entity => (entity.getAttribute('text') as { value?: string } | null)?.value === 'Exit VR');
    let node: Object3D | null | undefined = exit?.object3D;
    while (node) {
      if (!node.visible) return false;
      node = node.parent;
    }
    return Boolean(exit);
  });
  await expect.poll(panelVisible).toBe(true);
  await page.waitForTimeout(500); // let a few emulated headset frames render

  await page.evaluate(() => document.querySelector<Scene>('a-scene')?.exitVR());
  await expect.poll(() => page.evaluate(() => document.querySelector<Scene>('a-scene')?.is('vr-mode'))).toBe(false);
  await expect.poll(panelVisible).toBe(false);
  expect(problems).toEqual([]);
});
