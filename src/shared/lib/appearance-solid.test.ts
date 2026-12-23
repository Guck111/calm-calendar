// @vitest-environment jsdom
// Calm draws the main window on its own background, so Windows puts no glass under it; the other styles take the glass
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE, STYLES, saveAppearance, syncSolidMain } from "./appearance";

const mocks = vi.hoisted(() => ({
  tauri: true,
  invoke: vi.fn(async (_cmd: string, _args?: object): Promise<unknown> => undefined),
}));
vi.mock("@/shared/api/invoke", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
}));
vi.mock("@/shared/api/bus", async (real) => ({ ...(await real<object>()), broadcast: () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

beforeEach(() => {
  mocks.tauri = true;
  mocks.invoke.mockClear().mockImplementation(async () => undefined);
});

describe("syncSolidMain", () => {
  it.each(STYLES.map((style) => [style, style === "calm"] as const))("%s: the main window is solid: %s", async (style, solid) => {
    await syncSolidMain({ ...DEFAULT_APPEARANCE, style });
    expect(mocks.invoke.mock.calls).toEqual([["set_solid_main", { solid }]]);
  });

  it("goes nowhere in a browser", async () => {
    mocks.tauri = false;
    await syncSolidMain(DEFAULT_APPEARANCE);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("a refused command is not an error for the page", async () => {
    mocks.invoke.mockImplementation(async () => {
      throw new Error("refused");
    });
    await expect(syncSolidMain(DEFAULT_APPEARANCE)).resolves.toBeUndefined();
  });

  it("a saved style tells the app at once", async () => {
    saveAppearance({ ...DEFAULT_APPEARANCE, style: "paper" });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("set_solid_main", { solid: false }));
    saveAppearance(DEFAULT_APPEARANCE);
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("set_solid_main", { solid: true }));
  });
});
