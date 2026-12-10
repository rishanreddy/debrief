import type { Component } from 'aframe';
import { z } from 'zod';
import { THREE } from './runtime';
import { objectIsVisible } from './cad/PartRenderer';

const clickSchema = z.object({ intersection: z.object({ object: z.instanceof(THREE.Object3D) }) });

export function registerInteractions(): void {
  if (!AFRAME.components['robo-frame-meter']) {
    interface Meter extends Component { started: number; frames: number }
    AFRAME.registerComponent('robo-frame-meter', {
      init(this: Meter) { this.started = 0; this.frames = 0; },
      tick(this: Meter, time: number, delta: number) {
        const scene = this.el.sceneEl;
        if (!scene) return;
        scene.emit('robo-frame', { delta: Math.max(0, delta) / 1000 }, false);
        this.frames++;
        if (!this.started) this.started = time;
        if (time - this.started < 1000) return;
        const render = scene.renderer?.info.render;
        scene.emit('robo-performance', { fps: Math.round(this.frames * 1000 / (time - this.started)),
          calls: render?.calls ?? 0, triangles: render?.triangles ?? 0, immersive: scene.is('vr-mode') }, false);
        this.frames = 0; this.started = time;
      },
    });
  }
  if (!AFRAME.components['robo-mesh-selection']) {
    AFRAME.registerComponent('robo-mesh-selection', {
      events: {
        click(this: Component, event: Event) {
          if (!(event instanceof CustomEvent)) return;
          const detail: unknown = event.detail;
          const result = clickSchema.safeParse(detail);
          if (result.success && objectIsVisible(result.data.intersection.object)) this.el.emit('robo-mesh-picked', { object: result.data.intersection.object });
        },
      },
    });
  }
  if (!AFRAME.components['robo-ui-button']) {
    AFRAME.registerComponent('robo-ui-button', {
      schema: { action: { type: 'string' } },
      events: {
        click(this: Component<{ action: string }>) {
          this.el.emit('robo-action', { action: this.data.action });
        },
        mouseenter(this: Component) { this.el.setAttribute('material', 'color', '#345976'); },
        mouseleave(this: Component) { this.el.setAttribute('material', 'color', '#21374b'); },
      },
    });
  }
}
