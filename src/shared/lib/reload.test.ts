import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdReload, reloadHolder, requestReload } from "./reload";

const reload = vi.fn();
beforeEach(() => {
  reload.mockReset();
  vi.stubGlobal("window", { location: { reload } });
});
afterEach(() => void vi.unstubAllGlobals());

describe("reload of the window", () => {
  it("comes at once when nothing holds it", () => {
    requestReload();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("waits until everything that holds it lets go", () => {
    const [form, task] = [holdReload(), holdReload()];
    requestReload();
    form();
    expect(reload).not.toHaveBeenCalled();
    task();
    expect(reload).toHaveBeenCalledTimes(1);
    holdReload()();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not come when nobody asked for it", () => {
    holdReload()();
    expect(reload).not.toHaveBeenCalled();
  });

  it("a holder holds once and can hold again", () => {
    const hold = reloadHolder();
    hold(false);
    hold(true);
    hold(true);
    requestReload();
    expect(reload).not.toHaveBeenCalled();
    hold(false);
    hold(false);
    expect(reload).toHaveBeenCalledTimes(1);
    hold(true);
    requestReload();
    expect(reload).toHaveBeenCalledTimes(1);
    hold(false);
  });
});
