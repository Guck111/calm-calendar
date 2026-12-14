import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Write = { from: AppWindow; key: string; value: string };
type Message = { name: string; payload: unknown };
type AppWindow = {
  copy: Map<string, string>;
  onTheWay: string[];
  heard: [string, (payload: unknown) => void][];
  stored: ((e: { key: string }) => void)[];
};

const createDesktop = () => {
  const windows: AppWindow[] = [];
  const disk = new Map<string, string>();
  const writes: Write[] = [];
  const messages: Message[] = [];
  let current: AppWindow;

  const inWindow = <T>(w: AppWindow, run: () => T): T => {
    const before = current;
    current = w;
    try {
      return run();
    } finally {
      current = before;
    }
  };

  vi.stubGlobal("localStorage", {
    getItem: (key: string) => current.copy.get(key) ?? null,
    setItem: (key: string, value: string) => {
      current.copy.set(key, value);
      current.onTheWay.push(key);
      writes.push({ from: current, key, value });
    },
  });
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: (_name: string, handler: AppWindow["stored"][number]) => current.stored.push(handler),
    removeEventListener: () => {},
  });
  vi.stubGlobal("document", { documentElement: { dataset: {}, style: { setProperty: () => {}, removeProperty: () => {} } } });

  const deliverWrite = () => {
    const write = writes.shift();
    if (!write) return;
    disk.set(write.key, write.value);
    write.from.onTheWay.splice(write.from.onTheWay.indexOf(write.key), 1);
    for (const w of windows) {
      if (w === write.from || w.onTheWay.includes(write.key)) continue;
      w.copy.set(write.key, write.value);
      inWindow(w, () => w.stored.forEach((handler) => handler({ key: write.key })));
    }
  };
  const deliverMessage = () => {
    const message = messages.shift();
    if (!message) return;
    for (const w of windows)
      inWindow(w, () => w.heard.forEach(([name, handler]) => name === message.name && handler(message.payload)));
  };

  return {
    bus: {
      broadcast: (name: string, payload?: unknown) => void messages.push({ name, payload }),
      subscribe: (name: string, handler: (payload: unknown) => void) => {
        current.heard.push([name, handler]);
        return () => {};
      },
    },
    async open<M>(load: () => Promise<M>, follow: (module: M) => void = () => {}) {
      const opened: AppWindow = { copy: new Map(disk), onTheWay: [], heard: [], stored: [] };
      windows.push(opened);
      current = opened;
      vi.resetModules();
      const module = await load();
      follow(module);
      return <T>(run: (module: M) => T): T => inWindow(opened, () => run(module));
    },
    deliver(order: ("write" | "message")[]) {
      order.forEach((next) => (next === "write" ? deliverWrite() : deliverMessage()));
    },
    settle() {
      for (let left = 50; writes.length + messages.length > 0; left--) {
        if (!left) throw new Error("the windows answer each other without end");
        deliverWrite();
        deliverMessage();
      }
    },
    saved: (key: string): unknown => JSON.parse(disk.get(key) ?? "null"),
    writesLeft: (): number => writes.length,
    sent: (name: string): number => messages.filter((m) => m.name === name).length,
  };
};

let desktop: ReturnType<typeof createDesktop>;
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  broadcast: (name: string, payload?: unknown) => desktop.bus.broadcast(name, payload),
  subscribe: (name: string, handler: (payload: unknown) => void) => desktop.bus.subscribe(name, handler),
}));

beforeEach(() => {
  desktop = createDesktop();
});
afterEach(() => vi.unstubAllGlobals());

const ORDERS = [
  ["each write before its message", ["write", "message", "write", "message"]],
  ["both messages before the writes", ["message", "message", "write", "write"]],
  ["both writes before the messages", ["write", "write", "message", "message"]],
  ["the first write and message late, the second ones together", ["write", "message", "message", "write"]],
] as const;

const loadDisplay = async () => ({ ...(await import("./display")), ...(await import("./zones")), ...(await import("../shared/api/bus")) });
type Display = Awaited<ReturnType<typeof loadDisplay>>;
const openDisplay = async () => ({ settings: await desktop.open(loadDisplay), main: await desktop.open(loadDisplay, (m) => m.followDisplay()) });

const loadLook = async () => ({ ...(await import("../shared/lib/theme")), ...(await import("../shared/lib/appearance")), ...(await import("./ui-sound")) });
type Look = Awaited<ReturnType<typeof loadLook>>;
const openLook = async (follow: (m: Look, name: string) => void) => ({
  settings: await desktop.open(loadLook, (m) => follow(m, "settings")),
  main: await desktop.open(loadLook, (m) => follow(m, "main")),
});

describe.each(ORDERS)("two quick changes in the settings window, windows hear of them later: %s", (_name, order) => {
  const deliver = () => {
    desktop.deliver([...order]);
    desktop.settle();
  };

  it("week numbers turned on and at once off stay off everywhere", async () => {
    const { settings, main } = await openDisplay();
    for (const on of [true, false]) settings((m) => { m.weekNumbersToggled(on); m.broadcast("display-changed"); });
    deliver();
    expect([settings((m) => m.$weekNumbers.getState()), main((m) => m.$weekNumbers.getState()), desktop.saved("calm.weekNumbers")]).toEqual([false, false, false]);
  });

  it("the second time zone turned on and at once off stays off everywhere", async () => {
    const { settings, main } = await openDisplay();
    for (const enabled of [true, false]) settings((m) => { m.secondZoneChanged({ enabled }); m.broadcast("display-changed"); });
    deliver();
    expect([settings((m) => m.$secondZone.getState()), main((m) => m.$secondZone.getState()), desktop.saved("calm.secondZone")]).toEqual([null, null, { enabled: false, zone: "UTC" }]);
  });

  it("a subscription added and at once removed does not come back", async () => {
    const { settings, main } = await openDisplay();
    settings((m) => { m.feedAdded({ url: "https://a.example/x.ics", name: "A" }); m.broadcast("display-changed"); });
    settings((m) => { m.feedRemoved(m.$feeds.getState()[0].id); m.broadcast("display-changed"); });
    deliver();
    expect([settings((m) => m.$feeds.getState()), main((m) => m.$feeds.getState()), desktop.saved("calm.feeds")]).toEqual([[], [], []]);
  });

  it("two subscriptions added one right after the other both stay", async () => {
    const { settings, main } = await openDisplay();
    for (const name of ["A", "B"]) settings((m) => { m.feedAdded({ url: `https://${name}.example/x.ics`, name }); m.broadcast("display-changed"); });
    deliver();
    const names = (m: Display) => m.$feeds.getState().map((f) => f.name);
    expect([settings(names), main(names), desktop.saved("calm.feeds")]).toEqual([["A", "B"], ["A", "B"], [expect.objectContaining({ name: "A" }), expect.objectContaining({ name: "B" })]]);
  });

  it("the last of two holiday countries stays everywhere", async () => {
    const { settings, main } = await openDisplay();
    for (const region of ["PL", "DE"]) settings((m) => { m.holidayRegionChanged(region); m.broadcast("display-changed"); });
    deliver();
    expect([settings((m) => m.$holidayRegion.getState()), main((m) => m.$holidayRegion.getState()), desktop.saved("calm.holidays")]).toEqual(["DE", "DE", "DE"]);
  });

  it("quiet sounds turned on and at once off stay off everywhere", async () => {
    const { settings, main } = await openLook((m) => m.followUiSound());
    for (const on of [true, false]) settings((m) => m.uiSoundToggled(on));
    deliver();
    expect([settings((m) => m.$uiSound.getState()), main((m) => m.$uiSound.getState()), desktop.saved("calm.uiSound")]).toEqual([false, false, false]);
  });

  it("the last of two themes stays, and the window where it was chosen never goes back to the first", async () => {
    const shown: Record<string, unknown[]> = { settings: [], main: [] };
    const { settings } = await openLook((m, name) => m.followTheme((theme) => shown[name].push(theme)));
    for (const theme of ["dark", "light"] as const) settings((m) => m.saveTheme(theme));
    deliver();
    expect([shown.main.at(-1), desktop.saved("calm.theme")]).toEqual(["light", "light"]);
    expect(new Set(shown.settings)).toEqual(new Set(["light"]));
  });

  it("the last of two looks stays, and the window where it was chosen never goes back to the first", async () => {
    const shown: Record<string, unknown[]> = { settings: [], main: [] };
    const { settings } = await openLook((m, name) => m.followAppearance((look) => shown[name].push(look)));
    const first = settings((m) => ({ ...m.DEFAULT_APPEARANCE, accent: "violet" as const }));
    const last = { ...first, text: "inter" as const };
    for (const look of [first, last]) settings((m) => m.saveAppearance(look));
    deliver();
    expect([shown.main.at(-1), desktop.saved("calm.appearance")]).toEqual([last, last]);
    expect(new Set(shown.settings.map((look) => JSON.stringify(look)))).toEqual(new Set([JSON.stringify(last)]));
  });
});

describe("a setting read back from storage", () => {
  it("is neither saved nor sent again, so only the window where it was changed tells the others", async () => {
    const { settings } = await openDisplay();
    settings((m) => {
      m.feedAdded({ url: "https://a.example/x.ics", name: "A" });
      m.holidayRegionChanged("PL");
      m.weekNumbersToggled(true);
      m.secondZoneChanged({ enabled: true });
      m.broadcast("display-changed");
    });
    desktop.deliver(["write", "write", "write", "write"]);
    expect(desktop.sent("events-changed")).toBe(2);
    desktop.deliver(["message", "message", "message"]);
    expect([desktop.sent("events-changed"), desktop.writesLeft()]).toEqual([0, 0]);
  });

  it("the same value does not reach the calendar again", async () => {
    const { settings, main } = await openDisplay();
    settings((m) => m.feedAdded({ url: "https://a.example/x.ics", name: "A" }));
    desktop.settle();
    const changed = vi.fn();
    main((m) => m.$feeds.updates.watch(changed));
    settings((m) => { m.weekNumbersToggled(true); m.broadcast("display-changed"); });
    desktop.settle();
    expect(main((m) => m.$weekNumbers.getState())).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });
});
