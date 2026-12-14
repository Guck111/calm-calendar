// @vitest-environment jsdom
// The language or a format changes while an event is on its way to Google: the whole window, started as in the app, on
// the demo Google with its answer held. The event is sent once and what Google answers reaches the screen
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const google = vi.hoisted(() => ({
  /** events sent to be created */
  sent: [] as unknown[],
  answer: (_failure?: object) => {},
}));
vi.mock("./shared/api/mock", async (real) => {
  const { mockInvoke } = await real<typeof import("./shared/api/mock")>();
  return {
    mockInvoke: async (cmd: string, args: Record<string, unknown> = {}) => {
      if (cmd !== "google_request" || args.method !== "POST") return mockInvoke(cmd, args);
      google.sent.push(args.body);
      const failure = await new Promise<object | undefined>((done) => (google.answer = done));
      if (failure) throw failure;
      return mockInvoke(cmd, args);
    },
  };
});

beforeEach(() => {
  // Wednesday, 9:50
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 11, 9, 50));
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
  Object.defineProperty(document, "fonts", { value: new EventTarget(), configurable: true });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("calm.welcome", "true");
  document.body.innerHTML = '<div id="root"></div>';
  google.sent.length = 0;
  vi.resetModules();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

/** what another window does when a setting is chosen in it */
const chosenElsewhere = (key: string, value: string) =>
  act(async () => {
    localStorage.setItem(key, JSON.stringify(value));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });

const start = async (window_: string) => {
  window.history.replaceState(null, "", `/${window_}`);
  const i18n = await import("./shared/i18n");
  i18n.setLang("en", "en-GB");
  await act(async () => void (await import("./main")));
  return i18n;
};

const line = () => screen.getByRole("textbox", { name: "Quick add an event" }) as HTMLInputElement;
const addLine = async (text: string) => {
  await waitFor(() => expect(line()).toBeTruthy());
  await act(async () => {
    fireEvent.change(line(), { target: { value: text } });
  });
  // the calendar the event goes to is known
  await waitFor(() => expect(document.querySelector("[aria-live=polite] button")?.textContent).toContain("Personal"), { timeout: 5000 });
  const input = line();
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
  });
  expect(google.sent).toHaveLength(1);
  return input;
};
const changeEverything = async () => {
  await chosenElsewhere("calm.timeFormat", "12h");
  await chosenElsewhere("calm.weekStart", "sunday");
  await chosenElsewhere("calm.lang", "de");
};

it.each([["the main window", ""], ["the widget", "?window=widget"]])("a quick add in %s is sent once and shows up", async (_, window_) => {
  const { dictOf } = await start(window_);
  const input = await addLine("Held meeting today 10:30");
  await changeEverything();
  expect(input.getAttribute("aria-label")).toBe(dictOf("de").quick.label);
  expect(input.isConnected).toBe(true);
  expect(input.value).toBe("Held meeting today 10:30");
  expect(input.disabled).toBe(true);

  await act(async () => google.answer());
  await waitFor(() => expect(input.value).toBe(""));
  await waitFor(() => expect(screen.queryAllByText("Held meeting")).not.toHaveLength(0), { timeout: 5000 });
  expect(google.sent).toHaveLength(1);
});

it("a refusal after the change is shown in the new language, and the typed line stays to be sent again", async () => {
  const { dictOf } = await start("?window=widget");
  const input = await addLine("Held meeting today 10:30");
  await changeEverything();
  await act(async () => google.answer({ kind: "network", message: "offline" }));
  expect(await screen.findByText(dictOf("de").errors.network)).toBeTruthy();
  expect(input.value).toBe("Held meeting today 10:30");
  expect(google.sent).toHaveLength(1);
});
