// @vitest-environment jsdom
// The notice about usage statistics for people who updated from a version that had none
import { allSettled, fork } from "effector";
import { describe, expect, it, vi } from "vitest";
import { appStarted, fetchStatusFx } from "./auth";
import { $ratingOpen, $ratingState } from "./rating";
import { checkStoreFx } from "./store-build";
import { $statsNoticeOpen, $turnOffFailed, answerFx, checkNoticeFx, noticeKept, noticeTurnedOff, turnOffFx } from "./stats-notice";
import { minuteTicked } from "./view";
import { welcomeClosed } from "./welcome";

vi.mock("../shared/lib/log", async (real) => ({ ...(await real<object>()), logError: vi.fn() }));
const setUsageStats = vi.hoisted(() => vi.fn(async (_on: boolean, _from: string) => {}));
vi.mock("../shared/telemetry", async (real) => ({ ...(await real<object>()), setUsageStats }));

const setup = async ({ pending = true, turnOff = async () => {} } = {}) => {
  const calls: string[] = [];
  const scope = fork({
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
      [checkNoticeFx, async () => pending],
      [turnOffFx, async () => {
        calls.push("turn off");
        await turnOff();
      }],
      [answerFx, () => void calls.push("answered")],
      [checkStoreFx, () => true],
    ] as never,
  });
  await allSettled(appStarted, { scope });
  return { scope, calls, open: () => scope.getState($statsNoticeOpen) };
};

describe("notice about usage statistics after an update", () => {
  it("turns statistics off saying it was done in the notice", async () => {
    await turnOffFx();
    expect(setUsageStats).toHaveBeenCalledWith(false, "notice");
  });

  it("opens at start when the app says the notice has not been answered", async () => {
    expect((await setup()).open()).toBe(true);
  });

  it("stays closed for a new install and after an answer", async () => {
    expect((await setup({ pending: false })).open()).toBe(false);
  });

  it("stays closed when the app cannot be asked", async () => {
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
        [checkNoticeFx, () => Promise.reject(new Error("no app"))],
      ] as never,
    });
    await allSettled(appStarted, { scope });
    expect(scope.getState($statsNoticeOpen)).toBe(false);
  });

  it("OK closes it and tells the app once, leaving statistics on", async () => {
    const { scope, calls, open } = await setup();
    await allSettled(noticeKept, { scope });
    expect(open()).toBe(false);
    expect(calls).toEqual(["answered"]);
  });

  it("Turn off turns statistics off first, then tells the app", async () => {
    const { scope, calls, open } = await setup();
    await allSettled(noticeTurnedOff, { scope });
    expect(open()).toBe(false);
    expect(calls).toEqual(["turn off", "answered"]);
  });

  it("a failure to turn statistics off leaves the notice on screen and unanswered, saying so", async () => {
    const { scope, calls, open } = await setup({ turnOff: () => Promise.reject(new Error("disk")) });
    await allSettled(noticeTurnedOff, { scope });
    expect(calls).toEqual(["turn off"]);
    expect(open()).toBe(true);
    expect(scope.getState($turnOffFailed)).toBe(true);
  });

  it("forgets the failure when Turn off is pressed again", async () => {
    let fails = true;
    const { scope, open } = await setup({ turnOff: async () => { if (fails) throw new Error("disk"); } });
    await allSettled(noticeTurnedOff, { scope });
    fails = false;
    await allSettled(noticeTurnedOff, { scope });
    expect(scope.getState($turnOffFailed)).toBe(false);
    expect(open()).toBe(false);
  });

  it("forgets the failure as soon as Turn off is pressed again, before the switch answers", async () => {
    let answer: (() => void) | undefined;
    let fails = true;
    const turnOff = () => (fails ? Promise.reject(new Error("disk")) : new Promise<void>((resolve) => (answer = resolve)));
    const { scope, open } = await setup({ turnOff });
    await allSettled(noticeTurnedOff, { scope });
    fails = false;
    const pressedAgain = allSettled(noticeTurnedOff, { scope });
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(scope.getState($turnOffFailed)).toBe(false);
    answer?.();
    await pressedAgain;
    expect(open()).toBe(false);
  });

  it("the rating card waits while the notice is on screen", async () => {
    const scope = fork({
      values: [[$ratingState, { since: "2026-11-01", answered: false }]],
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "build", accounts: [] })],
        [checkNoticeFx, async () => true],
        [answerFx, () => {}],
        [checkStoreFx, () => true],
      ] as never,
    });
    await allSettled(welcomeClosed, { scope });
    await allSettled(minuteTicked, { scope, params: new Date(2026, 10, 20, 12) });
    await allSettled(appStarted, { scope });
    expect(scope.getState($ratingOpen)).toBe(false);
    await allSettled(noticeKept, { scope });
    expect(scope.getState($ratingOpen)).toBe(true);
  });
});
