// @vitest-environment jsdom
// Where the list or calendar of a field stands and what closes it
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveLangSetting, setLang } from "../shared/i18n";
import { renderRedrawn } from "./redraw.test-utils";
import { useFieldPopup } from "./useFieldPopup";

const GAP = 4;
const WIDTH = 150;
const HEIGHT = 200;

let renders: { placed: boolean; style: object }[] = [];

const Popup = ({ anchor, onClose }: { anchor: HTMLElement; onClose: (refocus: boolean) => void }) => {
  const { root, rtl, placed, style } = useFieldPopup(anchor, onClose);
  renders.push({ placed, style });
  return (
    <div ref={root} role="dialog" data-rtl={rtl} style={style}>
      <button type="button">inside</button>
    </div>
  );
};

const Unseen = ({ anchor, onClose }: { anchor: HTMLElement; onClose: (refocus: boolean) => void }) => {
  useFieldPopup(anchor, onClose);
  return null;
};

const rect = (top: number, left: number, width: number, height: number) => new DOMRect(left, top, width, height);

/** A field of 100 by 30 inside a window, with its own button, and a button beside the field */
const fieldAt = (top: number, left: number) => {
  const host = document.createElement("div");
  host.innerHTML = `<span><input><button type="button"><i></i></button></span><button type="button" class="other"></button>`;
  document.body.append(host);
  const anchor = host.querySelector("span") as HTMLElement;
  anchor.getBoundingClientRect = () => rect(top, left, 100, 30);
  return {
    host,
    anchor,
    text: host.querySelector("input") as HTMLElement,
    icon: host.querySelector("i") as HTMLElement,
    other: host.querySelector(".other") as HTMLElement,
  };
};

const open = (top = 100, left = 200) => {
  const field = fieldAt(top, left);
  const onClose = vi.fn();
  const view = render(<Popup anchor={field.anchor} onClose={onClose} />);
  return { ...field, onClose, ...view };
};
const popup = () => screen.getByRole("dialog");
const place = () => ({ top: popup().style.top, left: popup().style.left });
const px = (top: number, left: number) => ({ top: `${top}px`, left: `${left}px` });
const settle = (node: HTMLElement) => node.dispatchEvent(new Event("animationend", { bubbles: true }));

beforeEach(() => {
  renders = [];
  vi.stubGlobal("innerWidth", 1000);
  vi.stubGlobal("innerHeight", 700);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(HEIGHT);
});
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  document.documentElement.dir = "ltr";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the place of a field's popup", () => {
  it("is under the field, from its left edge", () => {
    open(100, 200);
    expect(place()).toEqual(px(130 + GAP, 200));
  });

  it("is hidden until it stands there", () => {
    open(100, 200);
    expect(renders[0]).toEqual({ placed: false, style: { visibility: "hidden", top: 0, left: 0 } });
    expect(renders.at(-1)).toEqual({ placed: true, style: { top: 134, left: 200 } });
  });

  it("is over the field once there is no room below, and under it while it just fits", () => {
    open(700 - HEIGHT - GAP - 30, 200);
    expect(place()).toEqual(px(700 - HEIGHT, 200));
    cleanup();
    open(700 - HEIGHT - GAP - 30 + 1, 200);
    expect(place()).toEqual(px(467 - GAP - HEIGHT, 200));
  });

  it("stays in the window: not over its top, not past its sides", () => {
    vi.stubGlobal("innerHeight", 250);
    open(100, 950);
    expect(place()).toEqual(px(GAP, 1000 - WIDTH - GAP));
    cleanup();
    open(100, -20);
    expect(place()).toEqual(px(GAP, GAP));
  });

  it("in right-to-left lines up with the right edge of the field", () => {
    document.documentElement.dir = "rtl";
    open(100, 200);
    expect(popup().dataset.rtl).toBe("true");
    expect(place()).toEqual(px(134, 300 - WIDTH));
  });

  it("follows the field once the form around it has stopped moving, even when the form keeps that to itself", () => {
    const { host, anchor } = open(106, 200);
    expect(place()).toEqual(px(140, 200));
    host.addEventListener("animationend", (e) => e.stopPropagation());
    anchor.getBoundingClientRect = () => rect(100, 198, 100, 30);
    act(() => void settle(host));
    expect(place()).toEqual(px(134, 198));
  });

  it("does not move when something else on the page stops moving", () => {
    const { other, anchor } = open(100, 200);
    anchor.getBoundingClientRect = () => rect(300, 400, 100, 30);
    act(() => void settle(other));
    expect(place()).toEqual(px(134, 200));
  });

  it("follows the field moved by the words of another language", () => {
    const { anchor } = fieldAt(100, 200);
    renderRedrawn(() => <Popup anchor={anchor} onClose={() => {}} />);
    anchor.getBoundingClientRect = () => rect(140, 200, 100, 30);
    saveLangSetting("de");
    expect(place()).toEqual(px(174, 200));
    localStorage.clear();
    setLang("ru");
  });

  it("follows when it is given another field", () => {
    const { rerender, onClose } = open(100, 200);
    const next = fieldAt(300, 400);
    rerender(<Popup anchor={next.anchor} onClose={onClose} />);
    expect(place()).toEqual(px(334, 400));
    fireEvent.pointerDown(next.icon);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("the browser's top layer", () => {
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "showPopover");
    Reflect.deleteProperty(HTMLElement.prototype, "hidePopover");
  });

  it("holds the popup while it is open, so the form cannot cut it, and it is measured once it is there", () => {
    const steps: string[] = [];
    const log = (step: string) =>
      function (this: HTMLElement) {
        steps.push(`${step} ${this.getAttribute("role")} ${this.popover}`);
      };
    Object.defineProperty(HTMLElement.prototype, "showPopover", { value: log("show"), configurable: true });
    Object.defineProperty(HTMLElement.prototype, "hidePopover", { value: log("hide"), configurable: true });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => {
      steps.push("measure");
      return HEIGHT;
    });
    const { rerender, unmount, anchor, onClose } = open();
    expect(steps.slice(0, 2)).toEqual(["show dialog manual", "measure"]);
    rerender(<Popup anchor={anchor} onClose={onClose} />);
    unmount();
    expect(steps.filter((step) => step !== "measure")).toEqual(["show dialog manual", "hide dialog manual"]);
  });
});

describe("what closes a field's popup", () => {
  const inside = () => screen.getByRole("button", { name: "inside" });
  const focusInside = () => act(() => inside().focus());

  it("a press in it and the focus in it do not", () => {
    const { onClose } = open();
    focusInside();
    fireEvent.pointerDown(inside());
    fireEvent.scroll(popup());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a press elsewhere does, and the focus goes back to the field only from the popup", () => {
    const { onClose } = open();
    fireEvent.pointerDown(document.body);
    expect(onClose.mock.calls).toEqual([[false]]);
    focusInside();
    fireEvent.pointerDown(document.body);
    expect(onClose.mock.calls).toEqual([[false], [true]]);
  });

  it("a press on the field's own button is left to the button; its text and other buttons close it", () => {
    const { onClose, text, icon, other } = open();
    fireEvent.pointerDown(icon);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(text);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(other);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("the focus that moves elsewhere does, and it stays there", () => {
    const { onClose, other } = open();
    focusInside();
    fireEvent.focusIn(other);
    expect(onClose.mock.calls).toEqual([[false]]);
  });

  it("a scroll of the page and a new size of the window do", () => {
    const { onClose, host } = open();
    focusInside();
    fireEvent.scroll(host);
    fireEvent(window, new Event("resize"));
    expect(onClose.mock.calls).toEqual([[true], [true]]);
  });

  it("a press and the focus do even when the page keeps them to itself", () => {
    const { onClose, other } = open();
    for (const type of ["pointerdown", "focusin"]) other.addEventListener(type, (e) => e.stopPropagation());
    fireEvent.pointerDown(other);
    fireEvent.focusIn(other);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("calls the newest handler it was given", () => {
    const { rerender, anchor, onClose } = open();
    const newest = vi.fn();
    rerender(<Popup anchor={anchor} onClose={newest} />);
    fireEvent.pointerDown(document.body);
    expect(onClose).not.toHaveBeenCalled();
    expect(newest).toHaveBeenCalledTimes(1);
  });

  it("a press elsewhere closes one that has nothing to show yet", () => {
    const { anchor } = fieldAt(100, 200);
    const onClose = vi.fn();
    render(<Unseen anchor={anchor} onClose={onClose} />);
    fireEvent.pointerDown(document.body);
    expect(onClose.mock.calls).toEqual([[false]]);
  });

  it("once closed it listens to nothing on the page", () => {
    const calls = { added: [] as unknown[][], removed: [] as unknown[][] };
    for (const target of [document, window]) {
      vi.spyOn(target, "addEventListener").mockImplementation((...args: unknown[]) => void calls.added.push(args));
      vi.spyOn(target, "removeEventListener").mockImplementation((...args: unknown[]) => void calls.removed.push(args));
    }
    const { anchor } = fieldAt(100, 200);
    const container = document.body.appendChild(document.createElement("div"));
    const ours = (list: unknown[][]) =>
      list.filter(([type]) => ["animationend", "pointerdown", "focusin", "scroll", "resize"].includes(type as string));
    const { unmount } = render(<Popup anchor={anchor} onClose={vi.fn()} />, { container });
    const added = ours(calls.added);
    unmount();
    expect(added).toHaveLength(5);
    expect(ours(calls.removed)).toEqual(added);
  });
});
