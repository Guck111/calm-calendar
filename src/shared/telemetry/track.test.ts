import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ tauri: true, loaded: false, invoke: vi.fn() }));
vi.mock(import("@tauri-apps/api/core"), async (importOriginal) => ({
  ...(await importOriginal()),
  // the page asks for the kept settings once, as it loads (src/shared/api/kept.test.ts): any other request is seen by the tests
  invoke: (...args: unknown[]) => {
    if (mocks.loaded || args[0] !== "kept_values") return mocks.invoke(...args);
    mocks.loaded = true;
    return Promise.resolve({});
  },
}));
const loadAnew = () => {
  vi.resetModules();
  mocks.loaded = false;
};
vi.mock(import("@/shared/api/invoke"), async (importOriginal) => ({
  ...(await importOriginal()),
  get inTauri() {
    return mocks.tauri;
  },
}));

const session = vi.hoisted(() => ({ demo: false }));
vi.mock("@/shared/api/active-account", () => ({ inDemo: () => session.demo }));

it("distinguishes preview use from account activity and sends no event details", () => {
  session.demo = true;
  try {
    track("demo_closed", {});
    track("tasks_state", { open: "1-9", panel: "tasks" });
    track("event_created", { via: "form" });
    track("event_deleted", {});
    expect(mocks.invoke.mock.calls).toEqual([
      ["track", { name: "demo_closed", props: {} }],
      ["track", { name: "demo_used", props: {} }],
    ]);
  } finally {
    session.demo = false;
  }
});

it.each(["tasks_panel_opened", "task_created", "task_completed"] as const)("counts %s as the first preview action once, separately from a real session", async (action) => {
  loadAnew();
  const { track } = await import("./track");
  const load = () => {
    track("calendar_loaded", {});
    track("tasks_state", { open: "1-9", panel: "tasks" });
  };
  const act = () => action === "task_created" ? track(action, { kind: "task" }) : track(action, {});
  session.demo = true;
  try {
    load();
    expect(mocks.invoke).not.toHaveBeenCalled();
    act();
    act();
    expect(mocks.invoke.mock.calls).toEqual([["track", { name: "demo_used", props: {} }]]);
  } finally {
    session.demo = false;
  }
  mocks.invoke.mockClear();
  load();
  act();
  expect(mocks.invoke.mock.calls).toEqual([
    ["track", { name: "calendar_loaded", props: {} }],
    ["track", { name: "tasks_state", props: { open: "1-9", panel: "tasks" } }],
    ["track", { name: action, props: action === "task_created" ? { kind: "task" } : {} }],
  ]);
});

const { answerStatsNotice, readStatsNotice, setUsageStats, track } = await import("./track");

beforeEach(() => {
  mocks.tauri = true;
  mocks.invoke.mockReset();
  mocks.invoke.mockResolvedValue(undefined);
});

describe("the switch", () => {
  it("is saved by the app; a failure reaches the caller", async () => {
    await setUsageStats(false, "notice");
    await setUsageStats(true, "settings");
    expect(mocks.invoke.mock.calls).toEqual([
      ["set_usage_stats", { enabled: false, from: "notice" }],
      ["set_usage_stats", { enabled: true, from: "settings" }],
    ]);
    mocks.invoke.mockRejectedValueOnce(new Error("disk"));
    await expect(setUsageStats(false, "sign_in")).rejects.toThrow("disk");
  });

  it("does nothing in a browser", async () => {
    mocks.tauri = false;
    await setUsageStats(false, "settings");
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("the notice after an update", () => {
  it("asks the app whether the notice is still to be answered, and tells it the answer came", async () => {
    mocks.invoke.mockResolvedValueOnce(true);
    expect(await readStatsNotice()).toBe(true);
    mocks.invoke.mockResolvedValueOnce(false);
    expect(await readStatsNotice()).toBe(false);
    await answerStatsNotice();
    expect(mocks.invoke.mock.calls).toEqual([["stats_notice"], ["stats_notice"], ["stats_notice_answered"]]);
  });

  it("in a browser there is no notice and nothing to tell", async () => {
    mocks.tauri = false;
    expect(await readStatsNotice()).toBe(false);
    await answerStatsNotice();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("in a browser the notice is played by a localStorage switch, for the interface tests", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    try {
      mocks.tauri = false;
      localStorage.setItem("calm.mockStatsNotice", "true");
      expect(await readStatsNotice()).toBe(true);
      await answerStatsNotice();
      expect(await readStatsNotice()).toBe(false);
      localStorage.setItem("calm.mockStatsNotice", JSON.stringify("yes"));
      expect(await readStatsNotice()).toBe(false);
      // the app never looks at the switch
      mocks.tauri = true;
      localStorage.setItem("calm.mockStatsNotice", "true");
      mocks.invoke.mockResolvedValueOnce(false);
      expect(await readStatsNotice()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("anonymous usage statistics from the interface", () => {
  it("hands the event name and its prop to Rust", () => {
    track("event_created", { via: "quick_add" });
    track("settings_changed", { key: "style", from: "classic", to: "calm" });
    expect(mocks.invoke.mock.calls).toEqual([
      ["track", { name: "event_created", props: { via: "quick_add" } }],
      ["track", { name: "settings_changed", props: { key: "style", from: "classic", to: "calm" } }],
    ]);
  });

  it("does nothing in a browser without the app", () => {
    mocks.tauri = false;
    track("event_created", { via: "form" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("a failure to count never reaches the window", async () => {
    const { process } = globalThis as unknown as { process: Record<"on" | "off", (event: string, listener: () => void) => void> };
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    mocks.invoke.mockRejectedValue(new Error("no backend"));
    expect(() => track("event_created", { via: "form" })).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

it("in the preview counts its use once and keeps the other events as they are", async () => {
  session.demo = true;
  try {
    mocks.tauri = false;
    loadAnew();
    (await import("./track")).track("event_deleted", {});
    expect(mocks.invoke).not.toHaveBeenCalled();
    mocks.tauri = true;
    loadAnew();
    const { track } = await import("./track");
    track("demo_used", {});
    track("demo_used", {});
    track("pending_delete", { outcome: "dropped_series_cut" });
    track("settings_changed", { key: "style", from: "classic", to: "calm" });
    expect(mocks.invoke.mock.calls).toEqual([
      ["track", { name: "demo_used", props: {} }],
      ["track", { name: "settings_changed", props: { key: "style", from: "classic", to: "calm" } }],
    ]);
  } finally {
    session.demo = false;
  }
});
