import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { springFrom, stepSpring, type Spring } from "../shared/lib/spring";

export type Offset = { x: number; y: number };

type Painter = (key: string, offset: Offset) => void;

/** springs of dropped events by event key, stepped once a frame while any is moving;
    each frame is painted straight onto the page, the grid hears only when a spring starts or ends */
const createSprings = (changed: (keys: ReadonlySet<string>) => void, paint: Painter) => {
  const springs = new Map<string, Spring>();
  let frame = 0;
  let last = 0;
  const publish = () => changed(new Set(springs.keys()));
  const tick = (now: number) => {
    const seconds = (now - last) / 1000;
    last = now;
    const count = springs.size;
    for (const [key, spring] of springs) {
      const next = stepSpring(spring, seconds);
      if (next) {
        springs.set(key, next);
        paint(key, { x: next.x, y: next.y });
      } else springs.delete(key);
    }
    frame = springs.size ? requestAnimationFrame(tick) : 0;
    if (springs.size !== count) publish();
  };
  return {
    offset: (key: string): Offset | undefined => {
      const spring = springs.get(key);
      return spring && { x: spring.x, y: spring.y };
    },
    release: (key: string, x: number, y: number) => {
      const fresh = !springs.has(key);
      springs.set(key, springFrom(x, y));
      paint(key, { x, y });
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
      if (fresh) publish();
    },
    stop: (key: string) => {
      if (springs.delete(key)) publish();
    },
    dispose: () => {
      cancelAnimationFrame(frame);
      frame = 0;
    },
  };
};

/** `paint` puts a springing event's offset on the page; `offset` gives the current one for a render */
export const useSprings = (paint: Painter) => {
  const [settling, setSettling] = useState<ReadonlySet<string>>(() => new Set());
  const painter = useRef(paint);
  useEffect(() => {
    painter.current = paint;
  });
  const [springs] = useState(() => createSprings(setSettling, (key, offset) => painter.current(key, offset)));
  useEffect(() => springs.dispose, [springs]);
  return { settling, offset: springs.offset, release: springs.release, stop: springs.stop };
};

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
const reducedMotion = () => window.matchMedia?.(REDUCED_MOTION);
const subscribe = (changed: () => void) => {
  const query = reducedMotion();
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
};

/** "reduce motion" in Windows: no lift and no spring */
export const useReducedMotion = () => useSyncExternalStore(subscribe, () => reducedMotion()?.matches ?? false);
