'use client';
import { useRef, type RefObject } from 'react';
import { cn } from '@/lib/utils';

type Props = {
  /** 'x' resizes left/right panes, 'y' resizes a bottom drawer. */
  axis: 'x' | 'y';
  /** Element whose box the fraction is measured against. */
  container: RefObject<HTMLElement>;
  /** Current size of the controlled pane as a 0..1 fraction of the container. */
  value: number;
  min: number;
  max: number;
  onChange: (fraction: number) => void;
  onDraggingChange?: (dragging: boolean) => void;
  label: string;
  className?: string;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Pointer and keyboard splitter. For axis 'x' the fraction is the left pane's width;
 * for axis 'y' it is the bottom drawer's height.
 */
export function ResizeHandle({ axis, container, value, min, max, onChange, onDraggingChange, label, className }: Props) {
  const active = useRef(false);

  const fractionAt = (clientX: number, clientY: number) => {
    const box = container.current?.getBoundingClientRect();
    if (!box) return value;
    return axis === 'x'
      ? (clientX - box.left) / box.width
      : (box.bottom - clientY) / box.height;
  };

  return (
    <div
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuemin={Math.round(min * 100)}
      aria-valuemax={Math.round(max * 100)}
      aria-valuenow={Math.round(value * 100)}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        active.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        onDraggingChange?.(true);
      }}
      onPointerMove={(event) => {
        if (!active.current) return;
        onChange(clamp(fractionAt(event.clientX, event.clientY), min, max));
      }}
      onPointerUp={(event) => {
        if (!active.current) return;
        active.current = false;
        event.currentTarget.releasePointerCapture(event.pointerId);
        onDraggingChange?.(false);
      }}
      onPointerCancel={() => {
        active.current = false;
        onDraggingChange?.(false);
      }}
      onDoubleClick={() => onChange(clamp((min + max) / 2, min, max))}
      onKeyDown={(event) => {
        const grow = axis === 'x' ? 'ArrowRight' : 'ArrowUp';
        const shrink = axis === 'x' ? 'ArrowLeft' : 'ArrowDown';
        if (event.key === grow || event.key === shrink) {
          event.preventDefault();
          event.stopPropagation();
          onChange(clamp(value + (event.key === grow ? 0.03 : -0.03), min, max));
        }
      }}
      className={cn(
        'group relative z-20 shrink-0 touch-none select-none outline-none',
        axis === 'x' ? '-mx-[3px] w-[7px] cursor-col-resize' : 'h-[7px] w-full cursor-row-resize',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute rounded-full bg-gold/0 transition-colors duration-150 group-hover:bg-gold/60 group-focus-visible:bg-gold group-active:bg-gold',
          axis === 'x' ? 'inset-y-0 left-[3px] w-px' : 'inset-x-0 top-[3px] h-px',
        )}
      />
    </div>
  );
}
