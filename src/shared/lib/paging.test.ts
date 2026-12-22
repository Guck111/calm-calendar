// Turning the pages fast loads only the period the turning stops on
import { allSettled, createEvent, createStore, createWatch, fork, scopeBind } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAST_STEP_MS, whenPagingStops } from "./paging";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const setup = () => {
  const turned = createEvent<number>();
  const $page = createStore(0).on(turned, (_, page) => page);
  const { stopped, $turning } = whenPagingStops($page);
  const scope = fork();
  const loaded: number[] = [];
  createWatch({ unit: stopped, scope, fn: () => loaded.push(scope.getState($page)) });
  const turn = scopeBind(turned, { scope });
  return { scope, turned, turn, loaded, turning: () => scope.getState($turning) };
};

describe("the period to load", () => {
  it("a single step is loaded at once, and so are steps far apart", async () => {
    const { turn, loaded, turning } = setup();
    turn(1);
    expect([loaded, turning()]).toEqual([[1], false]);
    await vi.advanceTimersByTimeAsync(FAST_STEP_MS);
    turn(2);
    expect([loaded, turning()]).toEqual([[1, 2], false]);
  });

  it("a held key loads the first period and the one it stops on, nothing in between", async () => {
    const { turn, loaded, turning } = setup();
    for (let page = 1; page <= 60; page++) {
      turn(page);
      await vi.advanceTimersByTimeAsync(33);
    }
    expect([loaded, turning()]).toEqual([[1], true]);
    await vi.advanceTimersByTimeAsync(FAST_STEP_MS);
    expect([loaded, turning()]).toEqual([[1, 60], false]);
    await vi.advanceTimersByTimeAsync(10 * FAST_STEP_MS);
    expect(loaded).toEqual([1, 60]);
  });

  it("the wait counts from the last step, and a later single step is at once again", async () => {
    const { turn, loaded } = setup();
    turn(1);
    await vi.advanceTimersByTimeAsync(100);
    turn(2);
    await vi.advanceTimersByTimeAsync(FAST_STEP_MS - 1);
    turn(3);
    await vi.advanceTimersByTimeAsync(FAST_STEP_MS - 1);
    expect(loaded).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1);
    expect(loaded).toEqual([1, 3]);
    turn(4);
    expect(loaded).toEqual([1, 3, 4]);
  });

  it("leaves nothing waiting once everything has settled", async () => {
    const { scope, turned, loaded } = setup();
    const both = [1, 2].map((page) => allSettled(turned, { scope, params: page }));
    await vi.runAllTimersAsync();
    await Promise.all(both);
    expect(loaded).toEqual([1, 2]);
  });
});
