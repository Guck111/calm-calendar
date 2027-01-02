// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isCovered, isOnList, onOtherWindow, openLayer, topWindow, useLayer } from "./layers";

const leaving: (() => void)[] = [];
afterEach(() => {
  for (const leave of leaving.splice(0)) leave();
  cleanup();
  document.body.innerHTML = "";
});

const escape = () => fireEvent.keyDown(document.body, { key: "Escape" });

/** a window in its backdrop, `z` its place among the others in CSS */
const open = (id: string, { z = "", atBottom = false } = {}) => {
  const backdrop = document.body.appendChild(document.createElement("div"));
  backdrop.style.zIndex = z;
  const el = backdrop.appendChild(document.createElement("div"));
  el.id = id;
  const onEscape = vi.fn();
  const leave = openLayer(el, onEscape, atBottom);
  leaving.push(leave);
  return { el, backdrop, onEscape, leave };
};

describe("the open windows", () => {
  it("nothing is open: the page has the keys, Escape too", () => {
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    expect([isCovered(), topWindow()]).toEqual([false, null]);
    escape();
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener("keydown", heard);
  });

  it("Escape goes to the last opened alone, then to the one under it", () => {
    const form = open("form");
    const menu = open("menu");
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    expect(topWindow()).toBe(menu.el);
    escape();
    fireEvent.keyDown(document.body, { key: "a" });
    expect([menu.onEscape, form.onEscape, heard].map((f) => f.mock.calls.length)).toEqual([1, 0, 1]);
    menu.leave();
    escape();
    expect([menu.onEscape, form.onEscape, heard].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
    form.leave();
    expect(isCovered()).toBe(false);
    window.removeEventListener("keydown", heard);
  });

  it("Escape held down closes one window, and the page does not hear it", () => {
    const form = open("form");
    const heard = vi.fn();
    window.addEventListener("keydown", heard);
    escape();
    fireEvent.keyDown(document.body, { key: "Escape", repeat: true });
    expect([form.onEscape, heard].map((f) => f.mock.calls.length)).toEqual([1, 0]);
    window.removeEventListener("keydown", heard);
  });

  it("one closed under another leaves the top one where it is", () => {
    const form = open("form");
    const menu = open("menu");
    form.leave();
    expect(topWindow()).toBe(menu.el);
    expect([form.el, menu.el].map(isOnList)).toEqual([false, true]);
  });

  it("the side panel stays under a form, whichever opened first", () => {
    const form = open("form");
    const panel = open("panel", { atBottom: true });
    expect(topWindow()).toBe(form.el);
    form.leave();
    expect(topWindow()).toBe(panel.el);
    expect(topWindow()).not.toBe(open("another").el.parentElement);
    expect(topWindow()?.id).toBe("another");
  });

  it("what the sign-in card makes inert does not count", () => {
    const card = open("card");
    const late = open("late");
    late.backdrop.setAttribute("inert", "");
    expect(topWindow()).toBe(card.el);
    card.leave();
    expect(isCovered()).toBe(false);
  });

  it("one opened from a higher or an equal one is drawn over it; from a lower one it keeps its place, as the panel does", () => {
    open("free", { z: "20" });
    expect(open("form", { z: "10" }).backdrop.style.zIndex).toBe("21");
    expect(open("shortcuts", { z: "21" }).backdrop.style.zIndex).toBe("22");
    expect(open("menu", { z: "30" }).backdrop.style.zIndex).toBe("30");
    expect(open("panel", { z: "6", atBottom: true }).backdrop.style.zIndex).toBe("6");
  });
});

describe("a window of the app", () => {
  const Window = ({ out }: { out: boolean }) => {
    const [presses, press] = useState(0);
    const ref = useRef<HTMLDivElement>(null);
    useLayer(ref, () => press(presses + 1), { open: out });
    return <div ref={ref}>{presses}</div>;
  };

  it("is on the list while it is open, and hears Escape with what it knows now", () => {
    const view = render(<Window out={false} />);
    expect(isCovered()).toBe(false);
    view.rerender(<Window out />);
    escape();
    escape();
    expect(screen.getByText("2")).toBe(topWindow());
    view.rerender(<Window out={false} />);
    escape();
    expect(isCovered()).toBe(false);
    expect(screen.getByText("2")).toBeTruthy();
    view.rerender(<Window out />);
    view.unmount();
    expect(isCovered()).toBe(false);
  });
});

describe("another window over the calendar", () => {
  const windowOf = (html: string) => {
    document.body.insertAdjacentHTML("beforeend", html);
    return document.body.lastElementChild as HTMLElement;
  };
  const told = () => Promise.resolve();

  it("is told of once it is open and once the last one is closed; the card of an event and the side panel are none", async () => {
    const heard = vi.fn();
    const stop = onOtherWindow(heard);
    const closeCard = openLayer(windowOf("<div data-event-card></div>"), () => {});
    const closePanel = openLayer(windowOf("<aside></aside>"), () => {}, true);
    await told();
    expect(heard).toHaveBeenLastCalledWith(false);
    const closeMenu = openLayer(windowOf("<div></div>"), () => {});
    await told();
    expect(heard).toHaveBeenLastCalledWith(true);
    heard.mockClear();
    // the menu opens the next one: there is no moment without a window
    closeMenu();
    const closeNext = openLayer(windowOf("<div></div>"), () => {});
    await told();
    expect(heard).not.toHaveBeenCalledWith(false);
    closeNext();
    await told();
    expect(heard).toHaveBeenLastCalledWith(false);
    heard.mockClear();
    stop();
    closeCard();
    closePanel();
    await told();
    expect(heard).not.toHaveBeenCalled();
  });
});
