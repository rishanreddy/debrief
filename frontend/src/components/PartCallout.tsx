import { useLayoutEffect, useRef, type RefObject } from 'react';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';
import type { SelectionAnchor } from '../types/viewer';

export function PartCallout({ name, number, anchor }: { name: string; number?: number; anchor: RefObject<SelectionAnchor> }) {
  const container = useRef<HTMLDivElement>(null);
  const pin = useRef<HTMLSpanElement>(null);
  const label = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const stage = container.current?.parentElement;
    const marker = pin.current;
    const callout = label.current;
    if (!stage || !marker || !callout) return;
    let active = true;
    let version = 0;
    const reference = { contextElement: stage, getBoundingClientRect() {
      const bounds = stage.getBoundingClientRect();
      const point = anchor.current;
      return new DOMRect(bounds.left + (point?.rect.left ?? -1000), bounds.top + (point?.rect.top ?? -1000), point?.rect.width ?? 0, point?.rect.height ?? 0);
    } };
    const update = () => {
      const point = anchor.current;
      marker.hidden = callout.hidden = !point;
      const current = ++version;
      if (!point) return;
      marker.style.transform = `translate(${point.x}px, ${point.y}px)`;
      void computePosition(reference, callout, { placement: 'top', middleware: [
        offset(10), flip({ boundary: stage, padding: 12 }), shift({ boundary: stage, padding: 12, crossAxis: true }),
      ] }).then(({ x, y }) => {
        if (active && current === version) callout.style.transform = `translate(${x}px, ${y}px)`;
      });
    };
    const cleanup = autoUpdate(reference, callout, update, { animationFrame: true });
    return () => { active = false; cleanup(); };
  }, [anchor, name]);
  return <div className="part-callout" ref={container} aria-hidden="true">
    <span ref={pin} className="part-location-pin" hidden><span /></span>
    <div ref={label} className="part-location-label" hidden>{number !== undefined && <span className="balloon" data-selected="true">{number}</span>}<span>{name}</span></div>
  </div>;
}
