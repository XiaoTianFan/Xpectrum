import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { clamp } from '../../lib/console/model';

export function Popover({
  title,
  anchor,
  children,
  close,
  className = '',
}: {
  title: string;
  anchor: DOMRect;
  children: ReactNode;
  close: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    d.showModal();
    // The soft keyboard can both shrink and pan the visible area without
    // changing innerHeight. Keep point entry and its submit button reachable.
    const screen = window.visualViewport;
    const position = () => {
      const x = screen?.offsetLeft ?? 0,
        y = screen?.offsetTop ?? 0;
      const w = screen?.width || innerWidth,
        h = screen?.height || innerHeight;
      d.style.maxHeight = Math.max(1, Math.floor(h - 16)) + 'px';
      d.style.maxWidth = Math.max(1, Math.floor(w - 16)) + 'px';
      const width = d.offsetWidth,
        height = d.offsetHeight;
      const left = anchor.left + anchor.width / 2 > x + w / 2 ? anchor.right - width : anchor.left;
      d.style.left = clamp(left, x + 8, x + Math.max(8, w - width - 8)) + 'px';
      const top = anchor.bottom + height + 10 < y + h ? anchor.bottom + 5 : anchor.top - height - 5;
      d.style.top = clamp(top, y + 8, y + Math.max(8, h - height - 8)) + 'px';
    };
    position();
    // A multi-axis automation menu changes height when a different lane
    // is chosen. Keep the new actions in view, including in landscape.
    const observer = new ResizeObserver(position);
    observer.observe(d);
    window.addEventListener('resize', position);
    screen?.addEventListener('resize', position);
    screen?.addEventListener('scroll', position);
    return () => {
      screen?.removeEventListener('resize', position);
      screen?.removeEventListener('scroll', position);
      observer.disconnect();
      d.close();
      window.removeEventListener('resize', position);
    };
  }, [anchor]);
  return (
    <dialog
      ref={ref}
      className={'studio-menu ' + className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
      onPointerDown={(e) => {
        if (e.target === ref.current) {
          e.preventDefault();
          close();
        }
      }}
    >
      <div
        onKeyDown={(e) => {
          if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !(e.target instanceof HTMLButtonElement)) return;
          const list = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button:enabled')];
          e.preventDefault();
          list[(list.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
        }}
      >
        {children}
      </div>
    </dialog>
  );
}
