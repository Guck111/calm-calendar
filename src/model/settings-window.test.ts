import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { logError } from "@/shared/lib/log";
import { $settingsDialogOpen, $settingsDialogSection, openSettingsFx, settingsClosed, settingsRequested, settingsSectionRequested } from "./settings-window";

const mocks = vi.hoisted(() => ({ tauri: true, broadcast: vi.fn(), invoke: vi.fn(async () => {}) }));
vi.mock("@/shared/api/invoke", async (real) => ({ ...(await real<object>()), invoke: mocks.invoke }));
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  broadcast: mocks.broadcast,
  get inTauri() {
    return mocks.tauri;
  },
}));

vi.mock("@/shared/lib/log", async (real) => ({ ...(await real<object>()), logError: vi.fn() }));

const setup = () => {
  const opened: number[] = [];
  const scope = fork({ handlers: [[openSettingsFx, () => void opened.push(1)]] });
  return { scope, opened, dialog: () => scope.getState($settingsDialogOpen) };
};

beforeEach(() => {
  mocks.tauri = true;
  vi.clearAllMocks();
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

  it("on a section: a new window gets it with the request, one already open is told to turn to it", async () => {
    await allSettled(settingsSectionRequested, { scope: fork(), params: "calendar" });
    expect(mocks.invoke.mock.calls).toEqual([["open_settings", { section: "calendar" }]]);
    expect(mocks.broadcast.mock.calls).toEqual([["settings-section", "calendar"]]);
  });

  it("without a section an open window stays on its own", async () => {
    await allSettled(settingsRequested, { scope: fork() });
    expect(mocks.invoke.mock.calls).toEqual([["open_settings"]]);
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });

  it("the dialog of the browser opens on the section, and next time on the first one again", async () => {
    mocks.tauri = false;
    const { scope } = setup();
    await allSettled(settingsSectionRequested, { scope, params: "calendar" });
    expect(scope.getState($settingsDialogSection)).toBe("calendar");
    await allSettled(settingsRequested, { scope });
    expect(scope.getState($settingsDialogSection)).toBe("look");
  });

  it("a window that fails to open is logged", async () => {
    const scope = fork({ handlers: [[openSettingsFx, () => Promise.reject(new Error("no window"))]] });
    await allSettled(settingsRequested, { scope });
    expect(logError).toHaveBeenCalledWith("the settings window did not open", new Error("no window"));
  });
});
