import { useEffect, useRef, useState, type DragEvent } from 'react';

function carriesFiles(event: { dataTransfer: DataTransfer | null }) {
  return Boolean(event.dataTransfer?.types.includes('Files'));
}

/** Share native file-drop feedback without changing how uploads are validated. */
export function useFileDrop({ disabled, onDrop }: { disabled: boolean; onDrop: (transfer: DataTransfer) => void }) {
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    // A file dropped beside the drop area must not make the browser leave the app.
    const keep = (event: globalThis.DragEvent) => { if (carriesFiles(event)) event.preventDefault(); };
    window.addEventListener('dragover', keep);
    window.addEventListener('drop', keep);
    return () => { window.removeEventListener('dragover', keep); window.removeEventListener('drop', keep); };
  }, []);
  return {
    dragging: dragging && !disabled,
    handlers: {
      onDragEnter(event: DragEvent<HTMLElement>) {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        depth.current++;
        if (!disabled) setDragging(true);
      },
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        event.preventDefault();
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setDragging(false);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        // The browser clears a drop's data when this handler returns.
        if (!disabled && event.dataTransfer.items.length) onDrop(event.dataTransfer);
      },
    },
  };
}
