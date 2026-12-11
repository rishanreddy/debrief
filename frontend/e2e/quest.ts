import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import type { Entity } from 'aframe';

// A scripted headset stands in for the real one so the app's own VR code runs end to end.
// This proves the code path, not how a real headset performs.
const emulator = readFileSync(createRequire(import.meta.url).resolve('iwer/build/iwer.min.js'), 'utf8');

export async function emulateQuest(page: Page, device: 'metaQuest2' | 'metaQuest3' = 'metaQuest2'): Promise<void> {
  await page.addInitScript(emulator);
  await page.addInitScript(name => {
    const { XRDevice, ...devices } = (window as unknown as { IWER: typeof import('iwer') }).IWER;
    // Chromium has its own, device-less WebXR; the emulator must replace it, not defer to it.
    new XRDevice(devices[name]).installRuntime({ forceInstall: true });
  }, device);
}

/** Activates a button on the VR panels as a controller trigger would, found by its label. */
export async function pressInVR(page: Page, label: string): Promise<void> {
  await page.evaluate(name => {
    const button = [...document.querySelectorAll<Entity>('[robo-ui-button]')].find(candidate => {
      const caption: unknown = candidate.querySelector<Entity>('[text]')?.getAttribute('text');
      return typeof caption === 'object' && caption !== null && 'value' in caption && caption.value === name;
    });
    if (!button) throw new Error(`No VR button is labeled ${name}.`);
    button.emit('click', {}, false);
  }, label);
}

export async function isImmersive(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const scene = document.querySelector<import('aframe').Scene>('a-scene');
    return Boolean(scene?.is('vr-mode')) && scene?.renderer.xr.isPresenting === true;
  });
}
