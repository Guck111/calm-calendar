// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveLangSetting, setLang } from "../shared/i18n";
import { renderRedrawn } from "./redraw.test-utils";
import { useFitText } from "./useFitText";

const Bar = ({ text }: { text: string }) => {
  const ref = useFitText<HTMLHeadingElement>(text);
  return (
    <header>
      <h2 ref={ref}>{text}</h2>
      <i />
      <button type="button">Search</button>
    </header>
  );
};

const LONG = "x".repeat(40);
let room = 1000;
let barExtra = 0;
let barFits = false;
let observers: { refit: () => void; observed: Element[]; disconnected: boolean }[] = [];

const title = () => screen.getByRole("heading");
const size = () => title().style.fontSize;
const widthAt = (el: HTMLElement) => (parseFloat(el.style.fontSize || "28") * (el.textContent?.length ?? 0)) / 2;
const refit = () => act(() => observers.forEach((o) => o.refit()));

beforeEach(() => {
  room = 1000;
  barExtra = 0;
  barFits = false;
  observers = [];
  const sheet = document.createElement("style");
  sheet.textContent = "h2 { font-size: 28px; }";
  document.head.append(sheet);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entry = { refit: () => {}, observed: [] as Element[], disconnected: false };
      constructor(refit: () => void) {
        this.entry.refit = refit;
        observers.push(this.entry);
      }
      observe(el: Element) {
        this.entry.observed.push(el);
      }
      disconnect() {
        this.entry.disconnected = true;
      }
    },
  );
  Object.defineProperty(document, "fonts", { value: new EventTarget(), configurable: true });
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    if (this.tagName === "H2") return widthAt(this);
    return barFits ? room : widthAt(this.querySelector("h2")!) + barExtra;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "H2" ? Math.min(room, widthAt(this)) : room;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.head.innerHTML = "";
  delete document.documentElement.dataset.style;
});

describe("a title that keeps whole by its size", () => {
  it("keeps the size of the style while it fits", () => {
    render(<Bar text={LONG} />);
    expect(size()).toBe("");
  });

  it("gets smaller by whole pixels until it fits", () => {
    room = 410;
    render(<Bar text={LONG} />);
    expect(size()).toBe("20px");
  });

  it("is never smaller than 12 px", () => {
    room = 10;
    render(<Bar text={LONG} />);
    expect(size()).toBe("12px");
  });

  it("gets smaller when the title is cut inside a bar that fits", () => {
    room = 410;
    barFits = true;
    render(<Bar text={LONG} />);
    expect(size()).toBe("20px");
  });

  it("also gets smaller when the title fits but its bar overflows", () => {
    room = 600;
    barExtra = 300;
    render(<Bar text={LONG} />);
    expect(size()).toBe("15px");
  });

  it("follows the size of its bar: smaller in a narrow bar, back to the style's size in a wide one", () => {
    render(<Bar text={LONG} />);
    expect(observers[0].observed).toContain(title().parentElement);
    room = 410;
    refit();
    expect(size()).toBe("20px");
    room = 1000;
    refit();
    expect(size()).toBe("");
  });

  it("follows its neighbours, but not the empty spacer, whose size depends on the title itself", () => {
    render(<Bar text={LONG} />);
    expect(observers[0].observed).toContain(screen.getByRole("button"));
    expect(observers[0].observed).not.toContain(title());
    expect(observers[0].observed).not.toContain(title().parentElement!.querySelector("i"));
  });

  it("fits again when the text changes", () => {
    room = 410;
    const { rerender } = render(<Bar text={LONG} />);
    rerender(<Bar text="short" />);
    expect(size()).toBe("");
  });

  it("fits again when its neighbours are written in another language, even if it reads the same", () => {
    renderRedrawn(() => <Bar text={LONG} />);
    room = 410;
    saveLangSetting("de");
    expect(size()).toBe("20px");
    localStorage.clear();
    setLang("ru");
  });

  it("fits again when the look of the page changes", async () => {
    render(<Bar text={LONG} />);
    room = 410;
    await act(async () => {
      document.documentElement.dataset.style = "paper";
    });
    expect(size()).toBe("20px");
  });

  it("fits again when a neighbour joins its bar", async () => {
    render(<Bar text={LONG} />);
    room = 410;
    await act(async () => {
      title().parentElement!.append(document.createElement("button"));
    });
    expect(size()).toBe("20px");
  });

  it("fits again when a font finishes loading", () => {
    render(<Bar text={LONG} />);
    room = 410;
    act(() => void document.fonts.dispatchEvent(new Event("loadingdone")));
    expect(size()).toBe("20px");
  });

  it("stops watching when it is gone", () => {
    const { unmount } = render(<Bar text={LONG} />);
    const fonts = vi.spyOn(document.fonts, "removeEventListener");
    const restyled = vi.spyOn(MutationObserver.prototype, "disconnect");
    unmount();
    expect(observers[0].disconnected).toBe(true);
    expect(restyled).toHaveBeenCalled();
    expect(fonts).toHaveBeenCalledWith("loadingdone", expect.any(Function));
  });
});
