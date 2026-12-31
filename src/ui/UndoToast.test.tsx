// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createWatch, scopeBind, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/model/deletions-send";
import { deleteClicked, eventMoved, eventOpened } from "@/model/editor";
import "@/model/undo-move";
import { UNDO_MS, UNDO_RESUME_MS, undoDismissed, undoPaused } from "@/model/undo-bar";
import { googleThatKeeps } from "@/shared/api/memory.test-utils";
import type { CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { appScope, MINE, renderIn } from "./app-scope.test-utils";
import { UndoToast } from "./UndoToast";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (real) => ({ ...(await real<object>()), ...(await import("@/shared/api/mine.test-utils")).mineOn(new Map()), googleRequest }));

const TITLES = { e1: "Dentist", e2: "Call", e3: "", e4: "Dentist", e5: "" };
type Id = keyof typeof TITLES;
let google: ReturnType<typeof googleThatKeeps>;
let events: CalendarEvent[];
let scope: Scope;
beforeEach(async () => {
  setLang("en");
  google = googleThatKeeps();
  google.calendars[MINE] = Object.entries(TITLES).map(([id, summary]) => ({
    id, summary, start: { dateTime: "2026-11-11T16:00:00Z" }, end: { dateTime: "2026-11-11T16:45:00Z" },
  }));
  googleRequest.mockImplementation(google.request);
  events = google.events();
  scope = await appScope({ events });
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLang("ru");
});

const toast = () => document.querySelector("[class*=toast]") as HTMLElement;
const said = () => toast().firstElementChild?.textContent;
/** longer than a bar stays by itself, also after it was held */
const LONG_MS = UNDO_MS + UNDO_RESUME_MS;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const remove = async (id: Id) => {
  scopeBind(eventOpened, { scope })(events.find((e) => e.id === id) as CalendarEvent);
  scopeBind(deleteClicked, { scope })();
  await pass(0);
};
const move = async (id: Id) => {
  const event = events.find((e) => e.id === id) as CalendarEvent;
  scopeBind(eventMoved, { scope })({ event, start: new Date(2026, 10, 12, 10), end: new Date(2026, 10, 12, 11) });
  await pass(0);
};

const show = async () => {
  const view = renderIn(scope, <UndoToast />);
  await remove("e1");
  return view;
};

/** the deletion is taken back: nothing is told, and nothing goes to Google later */
const expectUndone = async () => {
  await pass(60_000);
  expect(toast()).toBeNull();
  expect(google.writes).toEqual([]);
};

const ctrlZ = (over: KeyboardEventInit = {}, target: Window | Element = window) =>
  fireEvent.keyDown(target, { code: "KeyZ", key: "z", ctrlKey: true, ...over });

describe("undo bar", () => {
  it("Ctrl+Z does nothing while a card over the window switches it off", async () => {
    const { container } = await show();
    container.setAttribute("inert", "");
    ctrlZ();
    expect(said()).toBe("Deleted: Dentist");
    container.removeAttribute("inert");
    ctrlZ();
    await expectUndone();
  });

  it("nothing to undo: an empty region, Ctrl+Z does nothing", () => {
    const { container } = renderIn(scope, <UndoToast />);
    expect(container.firstElementChild?.getAttribute("aria-live")).toBe("polite");
    expect(container.firstElementChild?.childElementCount).toBe(0);
    // the key is left to the page
    expect(ctrlZ()).toBe(true);
  });

  it("names what was deleted or moved", async () => {
    renderIn(scope, <UndoToast />);
    await move("e2");
    expect(said()).toBe("Moved: Call");
    await remove("e1");
    expect(said()).toBe("Deleted: Dentist");
  });

  it("names an event without a title by the placeholder", async () => {
    renderIn(scope, <UndoToast />);
    await move("e3");
    expect(said()).toBe("Moved: (no title)");
    await remove("e5");
    expect(said()).toBe("Deleted: (no title)");
  });

  it("Undo and the cross", async () => {
    await show();
    expect(screen.getByRole("button", { name: "Undo" }).title).toBe("Ctrl+Z");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await expectUndone();
    await remove("e2");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(toast()).toBeNull();
    await pass(0);
    expect(google.writes).toEqual(["DELETE e2"]);
  });

  it("Ctrl+Z and Cmd+Z undo; with Shift, without Ctrl or another key they don't", async () => {
    await show();
    ctrlZ({ shiftKey: true });
    ctrlZ({ ctrlKey: false });
    ctrlZ({ code: "KeyY" });
    expect(said()).toBe("Deleted: Dentist");
    expect(ctrlZ()).toBe(false);
    await expectUndone();
    await remove("e2");
    ctrlZ({ ctrlKey: false, metaKey: true });
    await expectUndone();
  });

  it("Ctrl+Z while typing undoes the typing, not the deletion", async () => {
    await show();
    const field = document.createElement("input");
    const area = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    Object.defineProperty(editable, "isContentEditable", { value: true });
    document.body.append(field, area, editable);
    for (const target of [field, area, editable]) ctrlZ({}, target);
    expect(said()).toBe("Deleted: Dentist");
    const plain = document.createElement("div");
    document.body.append(plain);
    ctrlZ({}, plain);
    await expectUndone();
    for (const el of [field, area, editable, plain]) el.remove();
  });

  it("closing the window sends the deletion at once", async () => {
    await show();
    fireEvent(window, new Event("pagehide"));
    await pass(0);
    expect(google.writes).toEqual(["DELETE e1"]);
  });

  it("after the bar is gone the keys and leaving the window do nothing", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await pass(0);
    // with nothing to undo the model does nothing either: only the event tells that the bar still listens
    const dismissed = vi.fn();
    createWatch({ unit: undoDismissed, scope, fn: dismissed });
    expect(ctrlZ()).toBe(true);
    fireEvent(window, new Event("pagehide"));
    expect(dismissed).not.toHaveBeenCalled();
    expect(google.writes).toEqual(["DELETE e1"]);
  });

  it("mouse and focus hold the bar; it goes on only when both have left", async () => {
    await show();
    const paused = vi.fn();
    createWatch({ unit: undoPaused, scope, fn: paused });
    const stays = async () => {
      await pass(LONG_MS);
      expect(said()).toBe("Deleted: Dentist");
    };
    fireEvent.mouseEnter(toast());
    fireEvent.focus(screen.getByRole("button", { name: "Undo" }));
    await stays();
    // a second pause changes nothing on screen: only the event tells of it
    expect(paused).toHaveBeenCalledTimes(1);
    fireEvent.mouseLeave(toast());
    await stays();
    // focus moves inside the bar: still held
    fireEvent.blur(screen.getByRole("button", { name: "Undo" }), { relatedTarget: screen.getByRole("button", { name: "Close" }) });
    await stays();
    expect(google.writes).toEqual([]);
    fireEvent.blur(screen.getByRole("button", { name: "Close" }), { relatedTarget: document.body });
    await pass(LONG_MS);
    expect(toast()).toBeNull();
    expect(google.writes).toEqual(["DELETE e1"]);
  });

  // two days of one series have one title
  it.each([["moved", "Call"], ["deleted", "Dentist"]] as const)("a new bar starts unheld, also with the words of the one before: %s %s", async (kind, title) => {
    renderIn(scope, <UndoToast />);
    await (kind === "moved" ? move("e1") : remove("e1"));
    const before = toast();
    fireEvent.mouseEnter(before);
    await (kind === "moved" ? move("e2") : remove("e4"));
    expect(said()).toContain(title);
    // the browser tells a new element of the mouse that is on it already
    expect(toast()).not.toBe(before);
    fireEvent.mouseEnter(toast());
    await pass(LONG_MS);
    expect(said()).toContain(title);
  });
});
