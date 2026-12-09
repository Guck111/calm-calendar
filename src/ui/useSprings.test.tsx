// @vitest-environment jsdom
// Dropped events spring into their slots frame by frame; "reduce motion" in Windows turns motion off
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReducedMotion, useSprings, type Offset } from "./useSprings";

let frames: { id: number; fn: FrameRequestCallback }[] = [];
let clock = 0;
/** runs the frames asked so far, `ms` later than the last one */
const frame = (ms = 16) =>
  act(() => {
    clock += ms;
    const due = frames;
    frames = [];
    for (const f of due) f.fn(clock);
  });

beforeEach(() => {
  frames = [];
  clock = 1000;
  let next = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => (frames.push({ id: ++next, fn }), next));
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => void (frames = frames.filter((f) => f.id !== id)));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "matchMedia");
});

describe("springs of dropped events", () => {
  /** the hook with a painter that records each frame's offsets, and a count of the grid's renders */
  const springsHook = () => {
    const painted: [string, Offset][] = [];
    let renders = 0;
    const hook = renderHook(() => {
      renders++;
      return useSprings((key, offset) => painted.push([key, offset]));
    });
    return { ...hook, painted, renders: () => renders };
  };

  it("an event starts where it was let go and is painted closer to its slot each frame", () => {
    const { result, painted } = springsHook();
    act(() => result.current.release("a", 40, -20));
    expect(result.current.settling.has("a")).toBe(true);
    expect(result.current.offset("a")).toEqual({ x: 40, y: -20 });
    frame();
    const [key, after] = painted.at(-1) as [string, Offset];
    expect(key).toBe("a");
    expect(Math.abs(after.x)).toBeLessThan(40);
    expect(Math.abs(after.y)).toBeLessThan(20);
    expect(result.current.offset("a")).toEqual(after);
  });

  it("the grid renders when a spring starts and when it ends, not on every frame", () => {
    const { result, renders } = springsHook();
    const before = renders();
    act(() => result.current.release("a", 40, -20));
    for (let i = 0; i < 5; i++) frame();
    expect(renders() - before).toBe(1);
    for (let i = 0; i < 120 && result.current.settling.has("a"); i++) frame();
    expect(renders() - before).toBe(2);
  });

  it("is gone once the event rests, and asks for no more frames", () => {
    const { result } = springsHook();
    act(() => result.current.release("a", 40, -20));
    for (let i = 0; i < 120 && result.current.settling.has("a"); i++) frame();
    expect(result.current.settling.has("a")).toBe(false);
    expect(result.current.offset("a")).toBeUndefined();
    expect(frames).toHaveLength(0);
  });

  it("two events spring at once, each on its own", () => {
    const { result } = springsHook();
    act(() => result.current.release("a", 40, 0));
    frame();
    act(() => result.current.release("b", 0, 30));
    expect(result.current.offset("b")).toEqual({ x: 0, y: 30 });
    expect(frames).toHaveLength(1);
    frame();
    expect(result.current.offset("a")?.y).toBe(0);
    expect(result.current.offset("b")?.x).toBe(0);
  });

  it("an event dropped again while springing starts over from the new offset, painted at once", () => {
    const { result, painted } = springsHook();
    act(() => result.current.release("a", 40, 0));
    frame();
    act(() => result.current.release("a", -10, 5));
    expect(result.current.offset("a")).toEqual({ x: -10, y: 5 });
    expect(painted.at(-1)).toEqual(["a", { x: -10, y: 5 }]);
  });

  it("an event dropped again while springing does not render the grid again", () => {
    const { result, renders } = springsHook();
    act(() => result.current.release("a", 40, 0));
    const before = renders();
    act(() => result.current.release("a", -10, 5));
    expect(renders()).toBe(before);
  });

  it("an event picked up again stops springing", () => {
    const { result } = springsHook();
    act(() => result.current.release("a", 40, 0));
    act(() => result.current.stop("a"));
    expect(result.current.settling.has("a")).toBe(false);
    expect(result.current.offset("a")).toBeUndefined();
  });

  it("the first frame counts from the drop, not from when the page was opened", () => {
    const { result } = springsHook();
    clock = 50_000;
    act(() => result.current.release("a", 100, 0));
    frame(16);
    // a 16 ms step: k·x·dt² = 320 · 100 · 0.016² ≈ 8 px, not the 32 ms cap (≈ 33 px)
    expect(result.current.offset("a")?.x).toBeCloseTo(100 - 320 * 100 * 0.016 * 0.016, 6);
  });

  it("stops asking for frames when the grid goes away", () => {
    const { result, unmount } = springsHook();
    act(() => result.current.release("a", 40, 0));
    unmount();
    expect(frames).toHaveLength(0);
  });
});

describe("reduce motion", () => {
  const media = (matches: boolean) => {
    let listener: (() => void) | undefined;
    const query = {
      matches,
      addEventListener: (type: string, f: () => void) => type === "change" && (listener = f),
      removeEventListener: vi.fn(),
    };
    window.matchMedia = vi.fn(() => query) as never;
    return {
      query,
      change: (to: boolean) =>
        act(() => {
          query.matches = to;
          listener?.();
        }),
    };
  };

  it("follows the Windows setting and its changes", () => {
    const { change } = media(false);
    const { result } = renderHook(() => useReducedMotion());
    expect(window.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
    expect(result.current).toBe(false);
    change(true);
    expect(result.current).toBe(true);
  });

  it("stops listening when the grid goes away", () => {
    const { query } = media(true);
    const { result, unmount } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(true);
    unmount();
    expect(query.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  });

  it("without the media query (tests, old engines) motion stays on", () => {
    Reflect.deleteProperty(window, "matchMedia");
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
  });
});
