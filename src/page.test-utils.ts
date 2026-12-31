// An empty page for src/main.tsx to start in, as index.html gives it, with what jsdom does not have. The modules of
// the app are loaded anew by the next import, as in a new window
import { vi } from "vitest";

export const emptyPage = (): void => {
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
