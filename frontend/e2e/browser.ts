import { test as base, expect, type Locator, type Page } from '@playwright/test';
import type { Entity, Scene } from 'aframe';
import type { Material, Mesh, Object3D } from 'three';

export const test = base.extend<{ runtimeErrors: string[]; configured: boolean }>({
  configured: [true, { option: true }],
  runtimeErrors: [async ({ page, request, configured }, use) => {
    // Existing journeys exercise a configured workspace; first-run tests opt into real setup.
    const result = await request.put('/api/v1/setup', { data: { action: configured ? 'skip' : 'ai' } });
    expect(result.ok()).toBe(true);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await use(errors);
    expect(errors, 'Uncaught browser errors and unhandled rejections').toEqual([]);
  }, { auto: true }],
});
export { expect };

export async function ready(page: Page, kind: 'cad' | 'placeholder'): Promise<void> {
  // Already open, a click would only wait on a page that is busy loading CAD.
  const open = await page.getByRole('heading', { name: 'Practice mode', exact: true }).isVisible();
  if (!open) await workspaceAction(page, 'Robot inspection');
  for (const name of ['View options', 'Find a part', 'Demo problems']) {
    const button = page.getByRole('button', { name, exact: true });
    if (await button.getAttribute('aria-expanded') === 'false') await button.click();
  }
  await expect(page.getByText(kind === 'cad' ? 'Team CAD assembly' : 'Practice robot', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: kind === 'cad' ? 'Robot CAD' : 'Demo robot', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Backend connected', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Motor disconnect', exact: true })).toBeEnabled();
}

export async function captureMaterials(page: Page) {
  return page.evaluateHandle(() => {
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    if (!root) throw new Error('No loaded robot mesh.');
    const originals: { mesh: Mesh; material: Material | Material[] }[] = [];
    root.traverse(object => {
      if (object instanceof AFRAME.THREE.Mesh) originals.push({ mesh: object, material: object.material });
    });
    return originals;
  });
}

export async function sceneText(page: Page): Promise<string> {
  return page.evaluate(() => Array.from(document.querySelectorAll<Entity>('a-scene [text]')).map(element => {
    const text: unknown = element.getAttribute('text');
    return typeof text === 'object' && text !== null && 'value' in text && typeof text.value === 'string' ? text.value : '';
  }).join('\n'));
}

export async function canvasPoint(page: Page, part: string): Promise<{ x: number; y: number }> {
  await page.locator('a-scene canvas').scrollIntoViewIfNeeded();
  return page.evaluate(name => {
    const scene = document.querySelector<Scene>('a-scene');
    const root = document.querySelector<Entity>('.robot-interactable')?.getObject3D('mesh');
    if (!scene?.camera || !root) throw new Error('The scene is not ready for picking.');
    let target: Object3D | undefined;
    root.traverse(object => { if (object.userData.cadName === name || object.name === name) target = object; });
    if (!target) throw new Error(`No CAD node named ${name}.`);
    scene.object3D.updateMatrixWorld(true);
    const point = new AFRAME.THREE.Box3().setFromObject(target).getCenter(new AFRAME.THREE.Vector3()).project(scene.camera);
    const bounds = scene.canvas.getBoundingClientRect();
    return { x: bounds.left + (point.x + 1) * bounds.width / 2, y: bounds.top + (1 - point.y) * bounds.height / 2 };
  }, part);
}

export async function renderMemory(page: Page): Promise<{ geometries: number; textures: number }> {
  return page.evaluate(() => {
    const scene = document.querySelector<Scene>('a-scene');
    if (!scene?.camera || !scene.renderer) throw new Error('No renderer.');
    scene.renderer.render(scene.object3D, scene.camera);
    return { ...scene.renderer.info.memory };
  });
}

async function openRow(page: Page, label: string, selector: string): Promise<void> {
  const row = page.locator(selector).first();
  await expect(row).toBeVisible();
  if (!(await row.evaluate(element => (element as HTMLDetailsElement).open))) await page.getByText(label, { exact: true }).click();
  await expect(row).toHaveJSProperty('open', true);
}

/** A log page keeps everything optional about the whole log behind one quiet row. */
export const openMoreOptions = (page: Page) => openRow(page, 'More options', 'details.more-options');
/** ...and everything optional about the shown issue behind another. */
export const openMoreAboutIssue = (page: Page) => openRow(page, 'More about this issue', 'details.finding-more');

/** For the first highlight: the 3D engine and CAD load on demand, slowly on a busy computer. */
export const CAD_LOAD = { timeout: 45_000 };

/** A saved log opens on one page: the robot beside its findings. Its address appears once it is saved. */
export async function toRobot(page: Page): Promise<void> {
  await expect(page).toHaveURL(/log=/);
  await expect(page.getByRole('group', { name: 'Robot CAD view', exact: true })).toBeVisible(CAD_LOAD);
}


/** Wait for every running transition to end, so a scan never reads a colour halfway through a theme change. */
export async function settled(page: Page): Promise<void> {
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter(animation => animation instanceof CSSTransition).map(animation => animation.finished.catch(() => undefined))),
    new Promise(resolve => setTimeout(resolve, 1000)),
  ]));
}

/** A way to connect AI in the chooser. Its name is its title followed by what it offers. */
export function method(scope: Page | Locator, title: string): Locator {
  return scope.getByRole('button', { name: new RegExp(`^${title}\\b`) });
}



/** Only the suggested way to connect shows at first. The rest wait behind one quiet row. */
export async function otherWays(scope: Page | Locator): Promise<void> {
  const row = scope.getByText('Other ways to connect', { exact: true });
  if (!(await row.isVisible())) return;
  if (!(await row.evaluate(element => (element.closest('details') as HTMLDetailsElement).open))) await row.click();
}

/** The camera's position once any glide has finished: two reads a moment apart agree. */
export async function settledCamera(page: Page): Promise<number[]> {
  // A slow software renderer can skip a frame or two mid-glide, so stillness must last a while.
  const STILL = 4;
  let last: number[] = [];
  let still = 0;
  await expect.poll(async () => {
    const now = await page.evaluate(() => document.querySelector<Scene>('a-scene')?.camera
      .getWorldPosition(new AFRAME.THREE.Vector3()).toArray() ?? []);
    const same = now.length > 0 && now.length === last.length && now.every((value, index) => Math.abs(value - (last[index] ?? NaN)) < 1e-4);
    still = same ? still + 1 : 0;
    last = now;
    return still >= STILL;
  }, { intervals: [150], message: 'The camera should stop moving' }).toBe(true);
  return last;
}

/**
 * Wait for the camera to arrive at a position, not just to stop: a slow software renderer can
 * pause mid-glide long enough to look settled.
 */
export async function cameraArrivesAt(page: Page, target: number[], message: string): Promise<void> {
  await expect.poll(async () => {
    const now = await page.evaluate(() => document.querySelector<Scene>('a-scene')?.camera
      .getWorldPosition(new AFRAME.THREE.Vector3()).toArray() ?? []);
    return now.length === target.length && now.every((value, index) => Math.abs(value - (target[index] ?? NaN)) < 0.005);
  }, { message, timeout: 10_000 }).toBe(true);
}

/** Sidebar actions collapse into an accessible dialog on narrow windows. */
export async function workspaceAction(page: Page, name: string) {
  // The practice robot is reached from Settings, under Robot.
  if (name === 'Robot inspection') {
    await openSettings(page, 'Robot');
    await page.getByRole('button', { name: 'Open practice mode', exact: true }).click();
    return;
  }
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const label = name === 'VR workspace' || name === 'Use a headset' ? 'Review in VR' : name === 'Robot logs' ? 'Check a log' : name;
  const action = page.getByRole('button', { name: label === 'Settings' || label === 'Help' ? new RegExp(`^${label}$`) : new RegExp(`^${label}`) });
  await expect(menu.or(action).first()).toBeVisible();
  if (await menu.isVisible()) await menu.click();
  await action.click();
}

/** Settings is one page. Each part of it is a section in a short list beside the panel. */
export async function openSettings(page: Page, section: 'Appearance' | 'AI' | 'Robot' | 'Help' = 'Appearance') {
  const sections = page.getByRole('navigation', { name: 'Settings sections', exact: true });
  if (!(await sections.isVisible())) await workspaceAction(page, 'Settings');
  await sections.getByRole('button', { name: new RegExp(`^${section}\\b`) }).click();
  await expect(sections.getByRole('button', { name: new RegExp(`^${section}\\b`) })).toHaveAttribute('aria-current', 'page');
}

/** Connecting or changing AI happens under Settings, AI. */
export const openAISettings = (page: Page) => openSettings(page, 'AI');
