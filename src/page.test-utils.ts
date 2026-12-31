// An empty page for src/main.tsx to start in, as index.html gives it, with what jsdom does not have. The modules of
// the app are loaded anew by the next import, as in a new window
import { vi } from "vitest";

/** jsdom draws its frames by a timer of its own, one for all pages of a file: without it no later page would get a frame */
const FRAME_MS = 1000 / 60;
const timersOfPage = () => [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
let timers: ReturnType<typeof timersOfPage> | undefined;

/** The page goes with its test, as a closed window does: a timer left behind would go off in the next test, or with no
 *  window at all after the last one */
export const closePage = (): void => {
  for (const set of timers ?? []) {
    set.mock.results.forEach(({ value }, i) => {
      if (set.mock.calls[i][1] !== FRAME_MS) clearTimeout(value as number);
    });
    set.mockRestore();
  }
  timers = undefined;
};

export const emptyPage = (): void => {
  timers ??= timersOfPage();
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
  Object.defineProperty(document, "fonts", { value: new EventTarget(), configurable: true });
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
};
