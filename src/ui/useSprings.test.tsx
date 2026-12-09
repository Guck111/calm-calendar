// @vitest-environment jsdom
// Dropped events spring into their slots frame by frame; "reduce motion" in Windows turns motion off
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReducedMotion, useSprings } from "./useSprings";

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
  it("an event starts where it was let go and moves towards its slot each frame", () => {
    const { result } = renderHook(() => useSprings());
    act(() => result.current.release("a", 40, -20));
    expect(result.current.offsets.get("a")).toEqual({ x: 40, y: -20 });
    frame();
    const after = result.current.offsets.get("a") as { x: number; y: number };
    expect(Math.abs(after.x)).toBeLessThan(40);
    expect(Math.abs(after.y)).toBeLessThan(20);
  });

  it("is gone once the event rests, and asks for no more frames", () => {
    const { result } = renderHook(() => useSprings());
    act(() => result.current.release("a", 40, -20));
    for (let i = 0; i < 120 && result.current.offsets.has("a"); i++) frame();
    expect(result.current.offsets.has("a")).toBe(false);
    expect(frames).toHaveLength(0);
  });

  it("two events spring at once, each on its own", () => {
    const { result } = renderHook(() => useSprings());
    act(() => result.current.release("a", 40, 0));
    frame();
    act(() => result.current.release("b", 0, 30));
    expect(result.current.offsets.get("b")).toEqual({ x: 0, y: 30 });
    expect(frames).toHaveLength(1);
    frame();
    expect(result.current.offsets.get("a")?.y).toBe(0);
    expect(result.current.offsets.get("b")?.x).toBe(0);
  });

  it("an event dropped again while springing starts over from the new offset", () => {
    const { result } = renderHook(() => useSprings());
    act(() => result.current.release("a", 40, 0));
    frame();
    act(() => result.current.release("a", -10, 5));
    expect(result.current.offsets.get("a")).toEqual({ x: -10, y: 5 });
  });

  it("an event picked up again stops springing", () => {
    const { result } = renderHook(() => useSprings());
    act(() => result.current.release("a", 40, 0));
    act(() => result.current.stop("a"));
    expect(result.current.offsets.has("a")).toBe(false);
  });

  it("the first frame counts from the drop, not from when the page was opened", () => {
    const { result } = renderHook(() => useSprings());
    clock = 50_000;
    act(() => result.current.release("a", 100, 0));
    frame(16);
    // a 16 ms step: k·x·dt² = 320 · 100 · 0.016² ≈ 8 px, not the 32 ms cap (≈ 33 px)
    expect(result.current.offsets.get("a")?.x).toBeCloseTo(100 - 320 * 100 * 0.016 * 0.016, 6);
  });

  it("stops asking for frames when the grid goes away", () => {
    const { result, unmount } = renderHook(() => useSprings());
    act(() => result.current.release("a", 40, 0));
    unmount();
    expect(frames).toHaveLength(0);
  });
});

describe("reduce motion", () => {
  const media = (matches: boolean) => {
    let listener: (() => void) | undefined;
    const query = { matches, addEventListener: (_: string, f: () => void) => (listener = f), removeEventListener: vi.fn() };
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
