import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logError } from "../shared/lib/log";
import { $settingsDialogOpen, openSettingsFx, settingsClosed, settingsRequested } from "./settings-window";

const mocks = vi.hoisted(() => ({ tauri: true }));
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
}));

vi.mock("../shared/lib/log", async (real) => ({ ...(await real<object>()), logError: vi.fn() }));

const setup = () => {
  const opened: number[] = [];
  const scope = fork({ handlers: [[openSettingsFx, () => void opened.push(1)]] });
  return { scope, opened, dialog: () => scope.getState($settingsDialogOpen) };
};

beforeEach(() => {
  mocks.tauri = true;
});

describe("opening the settings", () => {
  it("in the app opens their window", async () => {
    const { scope, opened, dialog } = setup();
    await allSettled(settingsRequested, { scope });
    expect(opened).toEqual([1]);
    expect(dialog()).toBe(false);
  });

  it("in the browser opens the dialog until it is closed", async () => {
    mocks.tauri = false;
    const { scope, opened, dialog } = setup();
    await allSettled(settingsRequested, { scope });
    expect(dialog()).toBe(true);
    expect(opened).toEqual([]);
    await allSettled(settingsClosed, { scope });
    expect(dialog()).toBe(false);
  });

  it("a window that fails to open is logged", async () => {
    const scope = fork({ handlers: [[openSettingsFx, () => Promise.reject(new Error("no window"))]] });
    await allSettled(settingsRequested, { scope });
    expect(logError).toHaveBeenCalledWith("the settings window did not open", new Error("no window"));
  });
});
