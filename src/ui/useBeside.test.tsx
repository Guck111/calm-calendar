// @vitest-environment jsdom
// The event card stands next to the block it was opened from and follows it when sizes change
import { act, cleanup, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveFormatSetting, saveLangSetting, setFormat, setLang } from "../shared/i18n";
import { placeBeside, placeUnder } from "../shared/lib/beside";
import { renderRedrawn } from "./redraw.test-utils";
import { useBeside, useUnder } from "./useBeside";

const CARD = { width: 320, height: 240 };
const VIEWPORT = { width: 1200, height: 800 };

const Card = ({ eventKey }: { eventKey: string | null }) => {
  const { card, place } = useBeside(eventKey);
  return <div ref={card} data-testid="card" data-place={place ? `${place.left},${place.top}` : "none"} />;
};

type Rect = { x: number; y: number; width?: number; height?: number };

const setRect = (el: HTMLElement, { x, y, width = 100, height = 40 }: Rect) => {
  el.getBoundingClientRect = () =>
    ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
};

const block = (key: string, rect: Rect, parent: HTMLElement = document.querySelector("main")!) => {
  const el = document.createElement("button");
  el.dataset.eventKey = key;
  setRect(el, rect);
  parent.append(el);
  return el;
};

/** where the card should stand next to this block */
const beside = (rect: Rect, rtl = false) => {
  const { x, y, width = 100, height = 40 } = rect;
  const place = placeBeside({ x, y, width, height }, CARD, VIEWPORT, rtl)!;
  return `${place.left},${place.top}`;
};

const placed = () => screen.getByTestId("card").dataset.place;

let observers: { update: () => void; observed: Element[]; disconnected: boolean }[] = [];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      entry = { update: () => {}, observed: [] as Element[], disconnected: false };
      constructor(update: () => void) {
        this.entry.update = update;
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
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(CARD.width);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(CARD.height);
  Object.assign(window, { innerWidth: VIEWPORT.width, innerHeight: VIEWPORT.height });
  document.body.append(document.createElement("main"));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  localStorage.clear();
  setLang("ru");
  setFormat({ weekStart: "system" });
});

describe("the card beside its event", () => {
  it("stands nowhere in particular without an event", () => {
    block("a", { x: 100, y: 100 });
    render(<Card eventKey={null} />);
    expect(placed()).toBe("none");
  });

  it("stands next to the first block of the event on screen", () => {
    block("other", { x: 500, y: 500 });
    block("a", { x: 100, y: 100, width: 0 });
    block("a", { x: 100, y: 100, height: 0 });
    block("a", { x: 200, y: 300 });
    block("a", { x: 600, y: 300 });
    render(<Card eventKey="a" />);
    expect(placed()).toBe(beside({ x: 200, y: 300 }));
  });

  it("prefers the focused block of an event over several days", () => {
    block("a", { x: 200, y: 300 });
    block("a", { x: 600, y: 100 }).focus();
    render(<Card eventKey="a" />);
    expect(placed()).toBe(beside({ x: 600, y: 100 }));
  });

  it("ignores a focused block of another event", () => {
    block("a", { x: 200, y: 300 });
    block("b", { x: 600, y: 100 }).focus();
    render(<Card eventKey="a" />);
    expect(placed()).toBe(beside({ x: 200, y: 300 }));
  });

  it("looks for blocks only in the view", () => {
    block("a", { x: 200, y: 300 }, document.body);
    render(<Card eventKey="a" />);
    expect(placed()).toBe("none");
  });

  it("opens on the other side in right-to-left languages", () => {
    document.documentElement.dir = "rtl";
    block("a", { x: 500, y: 300 });
    render(<Card eventKey="a" />);
    expect(placed()).toBe(beside({ x: 500, y: 300 }, true));
    expect(placed()).not.toBe(beside({ x: 500, y: 300 }));
  });

  it("follows the block when the card or the window change size, and lets go when it is hidden", () => {
    const el = block("a", { x: 200, y: 300 });
    render(<Card eventKey="a" />);
    const [observer] = observers;
    expect(observer.observed).toEqual([screen.getByTestId("card")]);

    setRect(el, { x: 250, y: 320 });
    act(() => observer.update());
    expect(placed()).toBe(beside({ x: 250, y: 320 }));

    setRect(el, { x: 100, y: 120 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(placed()).toBe(beside({ x: 100, y: 120 }));

    setRect(el, { x: 100, y: 120, width: 0 });
    act(() => observer.update());
    expect(placed()).toBe("none");

    setRect(el, { x: 100, y: 120 });
    el.remove();
    act(() => observer.update());
    expect(placed()).toBe("none");
  });

  it("follows the block moved by another first day of the week", () => {
    const el = block("a", { x: 200, y: 300 });
    renderRedrawn(() => <Card eventKey="a" />);
    setRect(el, { x: 350, y: 300 });
    saveFormatSetting({ weekStart: "saturday" });
    expect(placed()).toBe(beside({ x: 350, y: 300 }));
  });

  it("moves to the block of another event, and stops following the old one", () => {
    block("a", { x: 200, y: 300 });
    block("b", { x: 600, y: 100 });
    const { rerender } = render(<Card eventKey="a" />);
    rerender(<Card eventKey="b" />);
    expect(placed()).toBe(beside({ x: 600, y: 100 }));
    expect(observers.map((o) => o.disconnected)).toEqual([true, false]);
    rerender(<Card eventKey={null} />);
    expect(placed()).toBe("none");
  });

  it("stops following once the card closes", () => {
    block("a", { x: 200, y: 300 });
    const removed = vi.spyOn(window, "removeEventListener");
    render(<Card eventKey="a" />);
    cleanup();
    expect(observers[0].disconnected).toBe(true);
    expect(removed).toHaveBeenCalledWith("resize", expect.any(Function));
  });
});

const Popup = ({ withButton = true }: { withButton?: boolean }) => {
  const button = useRef<HTMLButtonElement>(null);
  const { popup, place } = useUnder(button);
  return (
    <>
      {withButton && <button type="button" ref={button} data-testid="button" />}
      <div ref={popup} data-testid="card" data-place={place ? `${place.left},${place.top}` : "none"} />
    </>
  );
};

const TwoButtons = ({ under: chosen }: { under: "first" | "second" }) => {
  const first = useRef<HTMLButtonElement>(null);
  const second = useRef<HTMLButtonElement>(null);
  const { popup, place } = useUnder(chosen === "first" ? first : second);
  return (
    <>
      <button type="button" ref={first} data-testid="first" />
      <button type="button" ref={second} data-testid="second" />
      <div ref={popup} data-testid="card" data-place={place ? `${place.left},${place.top}` : "none"} />
    </>
  );
};

/** where the popup should hang under this button */
const under = (rect: Rect, rtl = false) => {
  const { x, y, width = 100, height = 40 } = rect;
  const place = placeUnder({ x, y, width, height }, CARD, VIEWPORT, rtl)!;
  return `${place.left},${place.top}`;
};

describe("the popup under its toolbar button", () => {
  const button = (rect: Rect) => setRect(screen.getByTestId("button"), rect);

  it("stands nowhere in particular without a button", () => {
    expect(() => render(<Popup withButton={false} />)).not.toThrow();
    expect(placed()).toBe("none");
  });

  it("hangs under the button, on the other side in right-to-left languages", () => {
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      return this.dataset.testid === "button"
        ? ({ x: 900, y: 16, width: 34, height: 34, left: 900, top: 16, right: 934, bottom: 50, toJSON: () => ({}) } as DOMRect)
        : original.call(this);
    };
    try {
      render(<Popup />);
      expect(placed()).toBe(under({ x: 900, y: 16, width: 34, height: 34 }));
      cleanup();
      document.documentElement.dir = "rtl";
      render(<Popup />);
      expect(placed()).toBe(under({ x: 900, y: 16, width: 34, height: 34 }, true));
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });

  it("follows the button when the popup or the window change size, and lets go when it is hidden", () => {
    render(<Popup />);
    const [observer] = observers;
    expect(observer.observed).toEqual([screen.getByTestId("card")]);

    button({ x: 700, y: 16, width: 34, height: 34 });
    act(() => observer.update());
    expect(placed()).toBe(under({ x: 700, y: 16, width: 34, height: 34 }));

    button({ x: 500, y: 16, width: 34, height: 34 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(placed()).toBe(under({ x: 500, y: 16, width: 34, height: 34 }));

    button({ x: 500, y: 16, width: 0, height: 34 });
    act(() => observer.update());
    expect(placed()).toBe("none");
  });

  it("a popup that grew after it opened scrolls in a lower window and stays under the button", () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(CARD.height);
    const rect = { x: 700, y: 16, width: 34, height: 34 };
    render(<Popup />);
    button(rect);
    act(() => observers[0].update());
    // the list came: the popup takes all the room down to the margin of the window
    height.mockReturnValue(730);
    Object.assign(window, { innerHeight: 700 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(placed()).toBe(under(rect));
    Object.assign(window, { innerHeight: 300 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(placed()).toBe("none");
  });

  it("a popup that got shorter needs only the room it takes now", () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(CARD.height);
    const rect = { x: 700, y: 16, width: 34, height: 34 };
    render(<Popup />);
    button(rect);
    height.mockReturnValue(100);
    Object.assign(window, { innerHeight: 200 });
    act(() => observers[0].update());
    expect(placed()).not.toBe("none");
  });

  it("follows the button moved by the longer words of another language", () => {
    renderRedrawn(() => <Popup />);
    button({ x: 700, y: 16, width: 34, height: 34 });
    saveLangSetting("de");
    expect(placed()).toBe(under({ x: 700, y: 16, width: 34, height: 34 }));
  });

  it("moves under another button when it is given one", () => {
    const { rerender } = render(<TwoButtons under="first" />);
    setRect(screen.getByTestId("first"), { x: 700, y: 16, width: 34, height: 34 });
    setRect(screen.getByTestId("second"), { x: 300, y: 16, width: 34, height: 34 });
    rerender(<TwoButtons under="second" />);
    expect(placed()).toBe(under({ x: 300, y: 16, width: 34, height: 34 }));
  });

  it("stops following once the popup closes", () => {
    const removed = vi.spyOn(window, "removeEventListener");
    render(<Popup />);
    cleanup();
    expect(observers[0].disconnected).toBe(true);
    expect(removed).toHaveBeenCalledWith("resize", expect.any(Function));
  });
});
