// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFirstRun, readWindowsLanguages } from "./install";

const mocks = vi.hoisted(() => ({ tauri: false, invoke: vi.fn(async (_cmd: string): Promise<unknown> => false) }));
vi.mock("./bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
}));
vi.mock("./invoke", async (real) => ({ ...(await real<object>()), invoke: mocks.invoke }));

beforeEach(() => {
  localStorage.clear();
  mocks.tauri = false;
});

describe("whether this is the first start of the app", () => {
  it("the app says it: nothing was kept from an earlier version", async () => {
    mocks.tauri = true;
    mocks.invoke.mockResolvedValueOnce(true);
    expect(await readFirstRun()).toBe(true);
    expect(mocks.invoke).toHaveBeenCalledWith("first_run");
  });

  it("in the browser a first start unless the update switch is on", async () => {
    expect(await readFirstRun()).toBe(true);
    localStorage.setItem("calm.mockEarlierRun", "true");
    expect(await readFirstRun()).toBe(false);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("the languages of Windows", () => {
  it("the app says them all: the page itself knows one", async () => {
    mocks.tauri = true;
    mocks.invoke.mockResolvedValueOnce(["en-US", "ko"]);
    expect(await readWindowsLanguages()).toEqual(["en-US", "ko"]);
    expect(mocks.invoke).toHaveBeenCalledWith("windows_languages");
  });

  it("in the browser those of the page", async () => {
    mocks.invoke.mockClear();
    expect(await readWindowsLanguages()).toBe(navigator.languages);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
