// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const reportCrash = vi.hoisted(() => vi.fn());
vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), reportCrash }));

const { catchUnhandled } = await import("./log");

const rejection = (reason: unknown): Event => Object.assign(new Event("unhandledrejection"), { reason });

beforeAll(catchUnhandled);
beforeEach(() => reportCrash.mockReset());

describe("unhandled window errors", () => {
  it("count as a window crash", () => {
    const error = new TypeError("x");
    window.dispatchEvent(new ErrorEvent("error", { error, message: "x" }));
    expect(reportCrash).toHaveBeenCalledWith(error);
  });

  it("count every rejected promise as a crash: a command the window did not handle too", () => {
    const error = new RangeError("x");
    const command = { kind: "network", message: "offline" };
    window.dispatchEvent(rejection(error));
    window.dispatchEvent(rejection(command));
    window.dispatchEvent(rejection("no such command"));
    window.dispatchEvent(rejection(null));
    expect(reportCrash.mock.calls).toEqual([[error], [command], ["no such command"], [null]]);
  });

  it("leave out a rejection the interface expects: an expired sign-in or a cancel is not a crash", () => {
    for (const kind of ["not_signed_in", "cancelled", "no_access", "file_too_large"]) {
      window.dispatchEvent(rejection({ kind, message: "x" }));
    }
    expect(reportCrash).not.toHaveBeenCalled();
  });
});
