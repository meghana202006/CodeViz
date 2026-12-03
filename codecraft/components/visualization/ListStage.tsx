'use client';
import {
  AnimatePresence, animate, motion, motionValue, useMotionValue, useTransform,
  type AnimationPlaybackControls, type MotionValue,
} from 'framer-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Step, ViewMode } from '@/lib/types';
import { cn } from '@/lib/utils';
import {
  BADGE_H, DATA_W, LEFT, NODE_H, NODE_W, PITCH, SOCKET_INSET, TOP,
  captionFor, diffFrames, morphRoute, nodeOrigin, pathOf, route, routeKind, socketPoint, worldSize,
  type ListFrame, type ListNodeView, type Pt, type Role, type RouteKind,
} from '@/src/utils/listModel';
import { glass, ViewToggle } from './ViewToggle';

/* Shared-layout spring for every glide: badges, node FLIP, camera. */
const SPRING = { type: 'spring', stiffness: 300, damping: 28 } as const;
/** Beat lengths at 1x. Divided by playback speed. */
const BEATS = { anticipate: 440, retarget: 680, settle: 600 };
const GHOST = 0.4;

type Phase = 'idle' | 'anticipate' | 'retarget' | 'settle';
type Beat = { phase: Phase; from: number; to: number };

type Props = {
  frames: ListFrame[];
  steps: Step[];
  /** 1-based playback index. */
  index: number;
  speed: number;
  onBusyChange: (busy: boolean) => void;
  view: ViewMode;
  onViewChange: (view: ViewMode) => void;
};

type Shown = ListNodeView & { origin: Pt };
type XY = { x: MotionValue<number>; y: MotionValue<number> };

const ZERO: XY = { x: motionValue(0), y: motionValue(0) };
const DONE = motionValue(1);

const shortAddr = (value: string) => (value.startsWith('0x') && value.length > 7 ? `0x…${value.slice(-4)}` : value);

function valueText(value: string) {
  if (value === '?') return <span className="italic text-ink-dim" title="Not written yet">?</span>;
  if (value === 'NULL') return <span className="text-ink-muted">NULL</span>;
  if (value.startsWith('0x')) return <span className="text-gold">{shortAddr(value)}</span>;
  return <span className="text-ink">{value}</span>;
}

/* ---------------------------------------------------------------- wire */

type WireProps = {
  from: XY;
  fromView: Pick<ListNodeView, 'slot' | 'row'>;
  to: XY | null;
  toView: Pick<ListNodeView, 'slot' | 'row'> | null;
  /** Previous target while the pointer is being retargeted. */
  oldTo?: XY | null;
  oldToView?: Pick<ListNodeView, 'slot' | 'row'> | null;
  oldIsUnset?: boolean;
  progress?: MotionValue<number>;
  active: boolean;
  markerId: string;
};

/** A pointer arrow whose path is recomputed from live node positions every frame. */
function Wire({ from, fromView, to, toView, oldTo, oldToView, oldIsUnset, progress, active, markerId }: WireProps) {
  const kind: RouteKind = routeKind(fromView, toView);
  const oldKind: RouteKind = oldTo === undefined ? kind : routeKind(fromView, oldToView ?? null);
  const morphing = oldTo !== undefined && progress !== undefined;
  const t = progress ?? DONE;
  const target = to ?? ZERO;
  const before = oldTo ?? ZERO;

  const d = useTransform(
    [from.x, from.y, target.x, target.y, before.x, before.y, t],
    ([fx, fy, tx, ty, ox, oy, p]: number[]) => {
      const s = socketPoint({ x: fx, y: fy });
      const next = route(kind, s, to ? { x: tx, y: ty } : null);
      if (!morphing) return pathOf(s, next);
      // Unset pointers grow out of the socket; set ones detach and arc to the new target.
      const prior = oldIsUnset
        ? { c1: s, c2: s, end: s }
        : route(oldKind, s, oldTo ? { x: ox, y: oy } : null);
      return pathOf(s, morphRoute(prior, next, p, kind === 'under' || oldKind === 'under'));
    },
  );

  return (
    <g>
      {active && (
        <motion.path
          d={d}
          fill="none"
          stroke="#f59e0b"
          strokeWidth={9}
          strokeLinecap="round"
          initial={{ opacity: 0 }}
          animate={{ opacity: 0.22 }}
          exit={{ opacity: 0 }}
          style={{ filter: 'blur(3px)' }}
        />
      )}
      <motion.path
        d={d}
        fill="none"
        stroke={active ? '#fbbf24' : '#f59e0b'}
        strokeWidth={active ? 2.5 : 1.8}
        strokeLinecap="round"
        markerEnd={`url(#${markerId})`}
        initial={{ pathLength: 0, opacity: 0 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
      />
    </g>
  );
}

/* ---------------------------------------------------------------- node */

function NodeBox({
  node, pos, ghost, pulse, landed, detached, pointed,
}: { node: Shown; pos: XY; ghost: boolean; pulse: boolean; landed: boolean; detached: boolean; pointed: boolean }) {
  return (
    <motion.div
      className="absolute left-0 top-0"
      style={{ x: pos.x, y: pos.y, width: NODE_W, height: NODE_H }}
      initial={{ opacity: 0, scale: 0.85 }}
      animate={{ opacity: ghost ? GHOST : 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.72, transition: { duration: 0.38, ease: [0.4, 0, 0.2, 1] } }}
      transition={{ opacity: { duration: 0.3 }, scale: SPRING }}
    >
      <div
        className={cn(
          'relative flex h-full overflow-visible rounded-xl border font-mono shadow-[0_14px_30px_-18px_rgba(0,0,0,0.95)] transition-[border-color,box-shadow,background-color] duration-300',
          // Light yellow: a pointer variable (head, cur, prev, ...) points at this node.
          pointed ? 'bg-[#3b3519]' : 'bg-surface',
          landed ? 'border-gold shadow-[0_0_0_4px_rgba(245,158,11,0.18)]'
            : pointed ? 'border-point/80 shadow-[0_0_0_4px_rgba(253,230,138,0.22)]' : 'border-line-strong',
          detached && 'border-dashed',
        )}
      >
        {/* Data chamber */}
        <div className="flex flex-col justify-center rounded-l-xl bg-obsidian/40 px-3" style={{ width: DATA_W }}>
          <span className="text-[9.5px] uppercase tracking-wider text-ink-dim">data</span>
          <span className="truncate text-[16px] leading-6">{valueText(node.data)}</span>
        </div>
        {/* Next-pointer socket */}
        <div className="relative flex flex-1 flex-col justify-center border-l border-line pl-3">
          <span className="text-[9.5px] uppercase tracking-wider text-ink-dim">next</span>
          <span className="text-[12px] leading-5">
            {node.next === 'NULL' ? (
              <span className="inline-flex items-center gap-1 text-ink-muted"><span aria-hidden>⏚</span>NULL</span>
            ) : valueText(node.next)}
          </span>
          <span
            className="absolute top-1/2 -translate-y-1/2"
            style={{ right: SOCKET_INSET - 5 }}
            aria-hidden
          >
            <span className={cn('block h-2.5 w-2.5 rounded-full border-2 border-obsidian', node.next === '?' ? 'bg-ink-dim' : 'bg-gold')} />
            {pulse && (
              <motion.span
                className="absolute -inset-1.5 rounded-full border-2 border-gold"
                initial={{ scale: 0.6, opacity: 0.9 }}
                animate={{ scale: [0.6, 1.9], opacity: [0.9, 0] }}
                transition={{ duration: 0.7, repeat: Infinity, ease: 'easeOut' }}
              />
            )}
          </span>
        </div>
      </div>
      <div className="mt-1 text-center font-mono text-[10px] text-ink-dim">{node.addr}</div>
    </motion.div>
  );
}

/* ---------------------------------------------------------------- badge */

function Badge({ role, at }: { role: Role; at: Pt }) {
  return (
    <motion.div
      className="absolute left-0 top-0 whitespace-nowrap rounded-full border px-2 font-mono text-[11px] font-medium leading-[20px] shadow-[0_4px_12px_-4px_rgba(0,0,0,0.8)]"
      style={{ color: role.color, borderColor: `${role.color}66`, backgroundColor: '#0d0f12', height: BADGE_H }}
      initial={{ opacity: 0, x: at.x, y: at.y - 8 }}
      animate={{ opacity: 1, x: at.x, y: at.y }}
      exit={{ opacity: 0, transition: { duration: 0.2 } }}
      transition={SPRING}
    >
      {role.label}
      {role.dangling && <span className="ml-1 text-danger">dangling</span>}
    </motion.div>
  );
}

/* ---------------------------------------------------------------- stage */

export function ListStage({ frames, steps, index, speed, onBusyChange, view, onViewChange }: Props) {
  const reduceMotion = useRef(false);
  const [beat, setBeat] = useState<Beat>({ phase: 'idle', from: index - 1, to: index - 1 });
  const progress = useMotionValue(1);
  const lastIndex = useRef(index);
  const busyRef = useRef(onBusyChange);
  busyRef.current = onBusyChange;

  useEffect(() => {
    reduceMotion.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);

  // A new trace (Run Trace, new sample) starts clean.
  useEffect(() => {
    lastIndex.current = index;
    setBeat({ phase: 'idle', from: index - 1, to: index - 1 });
    progress.set(1);
    busyRef.current(false);
    // Only on trace change; index changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frames]);

  // Three-beat choreography when stepping forward onto a pointer rewire.
  useEffect(() => {
    const from = lastIndex.current - 1;
    const to = index - 1;
    lastIndex.current = index;
    if (from === to) return undefined;
    const diff = diffFrames(frames[from], frames[to]);
    const timers: number[] = [];
    let anim: AnimationPlaybackControls | undefined;

    if (to === from + 1 && frames[from] && diff.rewires.length && !reduceMotion.current) {
      const k = 1 / speed;
      busyRef.current(true);
      progress.set(0);
      setBeat({ phase: 'anticipate', from, to });
      timers.push(window.setTimeout(() => {
        setBeat({ phase: 'retarget', from, to });
        anim = animate(progress, 1, { duration: (BEATS.retarget * k) / 1000, ease: [0.65, 0, 0.35, 1] });
      }, BEATS.anticipate * k));
      timers.push(window.setTimeout(() => setBeat({ phase: 'settle', from, to }), (BEATS.anticipate + BEATS.retarget) * k));
      timers.push(window.setTimeout(() => {
        setBeat({ phase: 'idle', from: to, to });
        busyRef.current(false);
      }, (BEATS.anticipate + BEATS.retarget + BEATS.settle) * k));
    } else {
      // Backward steps and jumps: no pause, just glide straight to the new state.
      progress.set(1);
      setBeat({ phase: 'idle', from: to, to });
      busyRef.current(false);
    }
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      anim?.stop();
    };
  }, [index, frames, speed, progress]);

  useEffect(() => () => busyRef.current(false), []);

  const target = frames[beat.to] ?? frames[index - 1];
  const before = frames[beat.from] ?? target;
  const early = beat.phase === 'anticipate' || beat.phase === 'retarget';
  const diff = useMemo(() => diffFrames(before === target ? undefined : before, target), [before, target]);
  const rewired = useMemo(() => new Map(diff.rewires.map((item) => [item.from, item])), [diff]);
  const focus = useMemo(() => {
    const set = new Set<string>();
    diff.rewires.forEach((item) => {
      set.add(item.from);
      if (item.oldTo.startsWith('0x')) set.add(item.oldTo);
      if (item.newTo.startsWith('0x')) set.add(item.newTo);
    });
    return set;
  }, [diff]);

  const landedOn = useMemo(() => new Set(diff.rewires.map((item) => item.newTo)), [diff]);

  // Beats 1–2 keep the old layout on screen; beat 3 lets the row settle into the new one.
  const shown = useMemo(() => {
    const map = new Map<string, Shown>();
    const layoutSource = early ? before : target;
    layoutSource.nodes.forEach((node, addr) => {
      const now = target.nodes.get(addr);
      map.set(addr, { ...node, data: now?.data ?? node.data, next: now && !rewired.has(addr) ? now.next : node.next, origin: nodeOrigin(node) });
    });
    target.nodes.forEach((node, addr) => {
      if (!map.has(addr)) map.set(addr, { ...node, origin: nodeOrigin(node) });
    });
    return map;
  }, [early, before, target, rewired]);

  // One position per node address, shared by its box, its badges and every wire that touches it.
  const positions = useRef(new Map<string, XY>());
  const positionOf = (addr: string, origin: Pt): XY => {
    let entry = positions.current.get(addr);
    if (!entry) {
      entry = { x: motionValue(origin.x), y: motionValue(origin.y) };
      positions.current.set(addr, entry);
    }
    return entry;
  };
  shown.forEach((node, addr) => positionOf(addr, node.origin));
  const layoutKey = [...shown.values()].map((node) => `${node.addr}:${node.origin.x}:${node.origin.y}`).join('|');
  useEffect(() => {
    const running: AnimationPlaybackControls[] = [];
    shown.forEach((node, addr) => {
      const entry = positions.current.get(addr);
      if (!entry) return;
      if (reduceMotion.current) {
        entry.x.set(node.origin.x);
        entry.y.set(node.origin.y);
        return;
      }
      running.push(animate(entry.x, node.origin.x, SPRING), animate(entry.y, node.origin.y, SPRING));
    });
    return () => running.forEach((item) => item.stop());
    // layoutKey captures every position change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  // Badges: stacked above their node; NULL and dangling pointers park on the NULL dock.
  const slots = Math.max(before.slots, target.slots);
  const dock: Pt = { x: LEFT + slots * PITCH, y: TOP + 10 };
  const badges = useMemo(() => {
    const stacks = new Map<string, number>();
    return target.roles.map((role) => {
      const node = role.target ? shown.get(role.target) : undefined;
      const key = node ? node.addr : 'dock';
      const depth = stacks.get(key) ?? 0;
      stacks.set(key, depth + 1);
      const base = node ? node.origin : dock;
      return { role, at: { x: base.x + 4, y: base.y - 8 - (depth + 1) * (BADGE_H + 4) } };
    });
  }, [target, shown, dock.x, dock.y]);
  const showDock = target.roles.some((role) => !role.target);

  // Camera: fit the whole world into the stage with the same spring.
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 800, height: 400 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const observer = new ResizeObserver(([entry]) => setBox({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const world = worldSize(target.slots >= before.slots ? target : before, showDock ? 0.6 : 0);
  // The world starts below the caption pill so over-the-row arcs never run into it.
  const CAPTION_CLEARANCE = 88;
  const scale = Math.min(1.15, (box.width - 24) / world.width, (box.height - CAPTION_CLEARANCE - 12) / world.height);
  const camera = {
    scale,
    x: Math.max(12, (box.width - world.width * scale) / 2),
    y: Math.max(CAPTION_CLEARANCE, (box.height - world.height * scale) / 2 + CAPTION_CLEARANCE / 2),
  };

  const step = steps[index - 1] ?? steps[0];
  const caption = captionFor(frames[index - 2], frames[index - 1] ?? target, diffFrames(frames[index - 2], frames[index - 1] ?? target), step.title);
  const headRole = target.roles.find((role) => role.name === target.headName);
  const markerId = 'cc-list-arrow';
  const markerHot = 'cc-list-arrow-hot';

  return (
    <div ref={stageRef} className="relative h-full w-full overflow-hidden bg-obsidian [background-image:radial-gradient(#222731_1px,transparent_1px)] [background-size:20px_20px]">
      <div className="absolute left-3 top-3 z-20"><ViewToggle view={view} onViewChange={onViewChange} /></div>
      {headRole && (
        <div className={cn(glass, 'absolute right-3 top-3 z-20 hidden items-center gap-2 px-2.5 py-1.5 font-mono text-[12px] sm:flex')}>
          <span className="text-ink-muted">{headRole.name}</span>
          <span className={headRole.target ? 'text-gold' : 'text-ink-dim'}>{headRole.target ?? 'NULL'}</span>
        </div>
      )}

      {/* Plain-English micro-caption */}
      <div className="pointer-events-none absolute inset-x-0 top-14 z-20 flex justify-center px-4" aria-live="polite">
        <AnimatePresence mode="wait" initial={false}>
          <motion.p
            key={caption}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.2 }}
            className={cn(glass, 'max-w-[min(640px,100%)] truncate rounded-full px-3.5 py-1 text-center text-[12.5px] text-ink')}
            title={caption}
          >
            <span className="mr-2 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full bg-gold align-middle" />
            {caption}
          </motion.p>
        </AnimatePresence>
      </div>

      <motion.div
        className="absolute left-0 top-0 origin-top-left"
        style={{ width: world.width, height: world.height }}
        initial={false}
        animate={camera}
        transition={SPRING}
      >
        <svg className="pointer-events-none absolute inset-0 overflow-visible" width={world.width} height={world.height} aria-hidden>
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="#f59e0b" />
            </marker>
            <marker id={markerHot} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="#fbbf24" />
            </marker>
          </defs>
          <AnimatePresence>
            {[...shown.values()].map((node) => {
              const change = rewired.get(node.addr);
              const fromPos = positions.current.get(node.addr)!;
              const pick = (value: string) => (value.startsWith('0x') && shown.has(value) ? value : null);
              const viewOf = (addr: string | null) => (addr ? shown.get(addr)! : null);
              if (change && early) {
                const oldAddr = pick(change.oldTo);
                const newAddr = pick(change.newTo);
                if (beat.phase === 'anticipate') {
                  if (change.oldTo === '?') return null;
                  return (
                    <Wire key={`w-${node.addr}`} from={fromPos} fromView={node} to={oldAddr ? positions.current.get(oldAddr)! : null} toView={viewOf(oldAddr)} active markerId={markerHot} />
                  );
                }
                return (
                  <Wire
                    key={`w-${node.addr}`}
                    from={fromPos}
                    fromView={node}
                    to={newAddr ? positions.current.get(newAddr)! : null}
                    toView={viewOf(newAddr)}
                    oldTo={oldAddr ? positions.current.get(oldAddr)! : null}
                    oldToView={viewOf(oldAddr)}
                    oldIsUnset={change.oldTo === '?'}
                    progress={progress}
                    active
                    markerId={markerHot}
                  />
                );
              }
              if (node.next === '?') return null;
              const to = pick(node.next);
              if (node.next !== 'NULL' && !to) return null;
              if (node.next === 'NULL') return null; // NULL is drawn inside the socket, not as a dangling stub.
              return (
                <Wire key={`w-${node.addr}`} from={fromPos} fromView={node} to={positions.current.get(to!)!} toView={viewOf(to)} active={false} markerId={markerId} />
              );
            })}
          </AnimatePresence>

          {/* Beat 2 landing: magnetic snap ripple on the new target. */}
          <AnimatePresence>
            {beat.phase === 'settle' && diff.rewires.map((item) => {
              const fromNode = shown.get(item.from);
              const toNode = item.newTo.startsWith('0x') ? shown.get(item.newTo) : undefined;
              if (!fromNode) return null;
              const prevView = frames[beat.from]?.nodes;
              const fromView = prevView?.get(item.from) ?? fromNode;
              const toView = toNode ? prevView?.get(toNode.addr) ?? toNode : null;
              const end = route(routeKind(fromView, toView), socketPoint(nodeOrigin(fromView)), toView ? nodeOrigin(toView) : null).end;
              return (
                <motion.circle
                  key={`ripple-${beat.to}-${item.from}`}
                  cx={end.x}
                  cy={end.y}
                  fill="none"
                  stroke="#fbbf24"
                  strokeWidth={2}
                  initial={{ r: 3, opacity: 0.9 }}
                  animate={{ r: 26, opacity: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.55, ease: 'easeOut' }}
                />
              );
            })}
          </AnimatePresence>
        </svg>

        <AnimatePresence>
          {[...shown.values()].map((node) => {
            const change = rewired.get(node.addr);
            return (
              <NodeBox
                key={node.addr}
                node={node}
                pos={positions.current.get(node.addr)!}
                ghost={early && focus.size > 0 && !focus.has(node.addr)}
                pulse={beat.phase === 'anticipate' && Boolean(change)}
                landed={(beat.phase === 'settle' && landedOn.has(node.addr)) || (!early && steps[index - 1]?.active === node.addr)}
                detached={Boolean(target.head) && !node.inHeadChain && node.row === 0}
                pointed={target.roles.some((role) => role.target === node.addr)}
              />
            );
          })}
        </AnimatePresence>

        {showDock && (
          <motion.div
            className="absolute left-0 top-0 grid h-10 w-16 place-items-center rounded-lg border border-dashed border-line-strong font-mono text-[11px] text-ink-dim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, x: dock.x, y: dock.y }}
            transition={SPRING}
          >
            <span><span aria-hidden className="mr-1">⏚</span>NULL</span>
          </motion.div>
        )}

        <AnimatePresence>
          {badges.map(({ role, at }) => <Badge key={role.key} role={role} at={at} />)}
        </AnimatePresence>
      </motion.div>

      {/* Beat indicator for learners scrubbing slowly */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-20 hidden gap-1.5 sm:flex" aria-hidden>
        {(['anticipate', 'retarget', 'settle'] as const).map((name, i) => (
          <span
            key={name}
            className={cn(
              'rounded-full border px-2 py-0.5 font-mono text-[10.5px] transition-colors duration-200',
              beat.phase === name ? 'border-gold/60 bg-gold/15 text-gold' : 'border-line text-ink-dim',
            )}
          >
            {i + 1} {name === 'anticipate' ? 'highlight' : name === 'retarget' ? 'retarget' : 'settle'}
          </span>
        ))}
      </div>
    </div>
  );
}
