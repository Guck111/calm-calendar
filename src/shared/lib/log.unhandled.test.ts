// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const reportCrash = vi.hoisted(() => vi.fn());
vi.mock("../telemetry", async (real) => ({ ...(await real<object>()), reportCrash }));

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

  it("count a rejected promise as a crash only when it holds a script error", () => {
    const error = new RangeError("x");
    window.dispatchEvent(rejection(error));
    // a command that failed in Rust is counted there by its codes
    window.dispatchEvent(rejection({ kind: "network", message: "offline" }));
    expect(reportCrash.mock.calls).toEqual([[error]]);
  });
});
