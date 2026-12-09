import { useEffect, useState, useSyncExternalStore } from "react";
import { springFrom, stepSpring, type Spring } from "../shared/lib/spring";

export type Offset = { x: number; y: number };

/** springs of dropped events by event key, stepped once a frame while any is moving */
const createSprings = (changed: (offsets: ReadonlyMap<string, Offset>) => void) => {
  const springs = new Map<string, Spring>();
  let frame = 0;
  let last = 0;
  const publish = () => changed(new Map([...springs].map(([key, { x, y }]) => [key, { x, y }])));
  const tick = (now: number) => {
    const seconds = (now - last) / 1000;
    last = now;
    for (const [key, spring] of springs) {
      const next = stepSpring(spring, seconds);
      if (next) springs.set(key, next);
      else springs.delete(key);
    }
    frame = springs.size ? requestAnimationFrame(tick) : 0;
    publish();
  };
  return {
    release: (key: string, x: number, y: number) => {
      springs.set(key, springFrom(x, y));
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
      publish();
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

export const useSprings = () => {
  const [offsets, setOffsets] = useState<ReadonlyMap<string, Offset>>(() => new Map());
  const [springs] = useState(() => createSprings(setOffsets));
  useEffect(() => springs.dispose, [springs]);
  return { offsets, release: springs.release, stop: springs.stop };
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
