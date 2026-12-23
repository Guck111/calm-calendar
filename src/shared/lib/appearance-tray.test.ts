// @vitest-environment jsdom
// The tray icon follows the palette in Calm and stays yellow in every other style
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACCENTS, DEFAULT_APPEARANCE, STYLES, saveAppearance, syncTrayIcon, trayPalette } from "./appearance";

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

describe("trayPalette", () => {
  it("is the chosen palette in Calm", () => {
    for (const accent of ACCENTS) expect(trayPalette({ ...DEFAULT_APPEARANCE, style: "calm", accent })).toBe(accent);
  });

  it("is yellow in every other style, whatever palette was chosen before", () => {
    for (const style of STYLES.filter((s) => s !== "calm"))
      for (const accent of ACCENTS) expect(trayPalette({ ...DEFAULT_APPEARANCE, style, accent })).toBe("yellow");
  });
});

describe("syncTrayIcon", () => {
  it("tells the app which palette the tray icon takes", async () => {
    await syncTrayIcon({ ...DEFAULT_APPEARANCE, accent: "violet" });
    await syncTrayIcon({ ...DEFAULT_APPEARANCE, style: "paper", accent: "scarlet" });
    expect(mocks.invoke.mock.calls).toEqual([
      ["set_tray_icon", { palette: "violet" }],
      ["set_tray_icon", { palette: "yellow" }],
    ]);
  });

  it("goes nowhere in a browser", async () => {
    mocks.tauri = false;
    await syncTrayIcon(DEFAULT_APPEARANCE);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("a refused command leaves the icon as it was without an error", async () => {
    mocks.invoke.mockImplementation(async () => {
      throw new Error("no tray");
    });
    await expect(syncTrayIcon(DEFAULT_APPEARANCE)).resolves.toBeUndefined();
  });

  it("a saved style or palette switches the icon at once", async () => {
    saveAppearance({ ...DEFAULT_APPEARANCE, accent: "scarlet" });
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("set_tray_icon", { palette: "scarlet" }));
  });
});
