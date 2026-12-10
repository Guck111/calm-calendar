import { describe, expect, it } from "vitest";
import { springFrom, stepSpring, type Spring } from "./spring";

const FRAME = 1 / 60;

/** steps a spring frame by frame until it rests; the offsets it went through */
const settle = (start: Spring, frame = FRAME) => {
  const path: Spring[] = [];
  let s: Spring | null = start;
  while (s && path.length < 1000) {
    s = stepSpring(s, frame);
    if (s) path.push(s);
  }
  return path;
};

describe("spring back to the slot", () => {
  it("starts where the event was let go, still", () => {
    expect(springFrom(30, -12)).toEqual({ x: 30, y: -12, vx: 0, vy: 0 });
  });

  it("a step pulls the offset back with k = 320 and damps the speed with c = 18", () => {
    const next = stepSpring({ x: 100, y: -50, vx: 10, vy: 0 }, 0.016) as Spring;
    const vx = 10 + (-320 * 100 - 18 * 10) * 0.016;
    const vy = (-320 * -50) * 0.016;
    expect(next.vx).toBeCloseTo(vx, 9);
    expect(next.vy).toBeCloseTo(vy, 9);
    expect(next.x).toBeCloseTo(100 + vx * 0.016, 9);
    expect(next.y).toBeCloseTo(-50 + vy * 0.016, 9);
  });

  it("a long pause between frames counts as 32 ms", () => {
    const s = springFrom(80, 40);
    expect(stepSpring(s, 0.5)).toEqual(stepSpring(s, 0.032));
  });

  it("time going backwards moves nothing", () => {
    const s = { x: 5, y: 6, vx: 7, vy: 8 };
    expect(stepSpring(s, -0.01)).toEqual(s);
  });

  it("rests once both offsets are under 0.3 px and both speeds under 6 px/s", () => {
    expect(stepSpring({ x: 0.2, y: -0.2, vx: 1, vy: -1 }, 0)).toBeNull();
    expect(stepSpring({ x: 0.2, y: 0.4, vx: 1, vy: 1 }, 0)).not.toBeNull();
    expect(stepSpring({ x: 0.2, y: 0.2, vx: 1, vy: 7 }, 0)).not.toBeNull();
    expect(stepSpring({ x: 0.2, y: 0.2, vx: -7, vy: 1 }, 0)).not.toBeNull();
    expect(stepSpring({ x: 0.3, y: 0, vx: 0, vy: 0 }, 0)).not.toBeNull();
    expect(stepSpring({ x: 0, y: 0, vx: 0, vy: -6 }, 0)).not.toBeNull();
  });

  it("swings past the slot and comes to rest within a second", () => {
    const path = settle(springFrom(120, -80));
    expect(path.length * FRAME).toBeLessThan(1);
    expect(Math.min(...path.map((s) => s.x))).toBeLessThan(-1);
    expect(Math.max(...path.map((s) => s.y))).toBeGreaterThan(1);
  });
});
