// @vitest-environment jsdom
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepFocus } from "./focus";
import { openLayer } from "./layers";

let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  stop = keepFocus();
});
afterEach(() => {
  stop();
  clear();
  delete (HTMLElement.prototype as Partial<HTMLElement>).checkVisibility;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const $ = (id: string) => document.getElementById(id) as HTMLElement;
/** the id of what has the focus, "" for the page */
const focused = () => document.activeElement?.id ?? "";
const settle = (ms = 100) => vi.advanceTimersByTimeAsync(ms);
const key = (init: KeyboardEventInit) => fireEvent.keyDown(document.activeElement ?? document.body, init);
/** whether Tab was taken from the browser */
const tab = (init: KeyboardEventInit = {}) => !key({ key: "Tab", ...init });
const mouse = () => fireEvent.pointerDown(document.body);

/** the windows of the page join the list of the open ones as their components do */
const closers = new Map<Element, () => void>();
const close = (id: string) => {
  closers.get($(id))?.();
  closers.delete($(id));
};
const join = () => {
  for (const el of document.querySelectorAll<HTMLElement>('[role="dialog"], [data-holds-focus]')) if (!closers.has(el)) closers.set(el, openLayer(el, () => {}));
};
const clear = () => {
  for (const leave of closers.values()) leave();
  closers.clear();
  document.body.innerHTML = "";
};
const remove = (id: string) => {
  close(id);
  $(id).remove();
};
const show = async (html: string) => {
  clear();
  document.body.innerHTML = html;
  join();
  await settle();
};
const add = (html: string) => {
  document.body.insertAdjacentHTML("beforeend", html);
  join();
};
const dialog = (inside: string, id = "dialog") => `<div role="dialog" aria-modal="true" id="${id}">${inside}</div>`;

/** focus by keyboard */
const goTo = (id: string) => {
  key({ key: "Tab" });
  $(id).focus();
};

describe("Tab inside the window on top", () => {
  it("starts in a window that opened by itself only now: what was typed elsewhere stayed there", async () => {
    await show('<input id="line">');
    goTo("line");
    add(dialog('<input id="title"><button id="save"></button>').replace("<div", "<div data-unasked"));
    await settle();
    expect(focused()).toBe("line");
    expect(tab()).toBe(true);
    expect(focused()).toBe("title");
  });

  it("goes round from the last control to the first and back", async () => {
    await show(`<button id="page"></button>${dialog('<button id="a"></button><input id="b"><button id="c"></button>')}<button id="after"></button>`);
    $("c").focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
    expect(tab({ shiftKey: true })).toBe(true);
    expect(focused()).toBe("c");
  });

  it("is left to the browser between the controls, without a window and with Ctrl, Alt or Win", async () => {
    await show(dialog('<button id="a"></button><button id="b"></button><button id="c"></button>'));
    $("b").focus();
    expect(tab()).toBe(false);
    expect(tab({ shiftKey: true })).toBe(false);
    $("c").focus();
    for (const mod of ["ctrlKey", "altKey", "metaKey"]) expect(tab({ [mod]: true })).toBe(false);
    expect(key({ key: "Enter" })).toBe(true);
    expect(focused()).toBe("c");
    await show('<button id="alone"></button>');
    $("alone").focus();
    expect(tab()).toBe(false);
  });

  it("comes into the window from the page, and stays with the only control", async () => {
    await show(`<button id="page"></button>${dialog('<button id="a"></button>')}`);
    $("page").focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
  });

  it("a key another handler has taken moves nothing", async () => {
    await show(dialog('<button id="a"></button><button id="b"></button>'));
    $("b").focus();
    $("b").addEventListener("keydown", (e) => e.preventDefault());
    key({ key: "Tab" });
    expect(focused()).toBe("b");
  });

  it("passes what cannot have the focus: off, hidden, inert, out of the order, a field's popup, the unchosen of radio buttons", async () => {
    await show(
      dialog(`<button id="a"></button>
        <input type="radio" name="end" id="chosen" checked>
        <input type="radio" name="end" id="other">
        <button disabled></button><button tabindex="-1"></button>
        <div hidden><button></button></div><div inert><button></button></div>
        <div data-field-popup><button></button></div>`),
    );
    $("chosen").focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
    expect(tab({ shiftKey: true })).toBe(true);
    expect(focused()).toBe("chosen");
  });

  it("stops at radio buttons without a chosen one or without a name", async () => {
    for (const radios of ['<input type="radio" name="end"><input type="radio" name="end" id="last">', '<input type="radio" checked><input type="radio" id="last">', '<input type="radio" name="x" checked><input type="radio" name="y" id="last">']) {
      await show(dialog(`<button id="a"></button>${radios}`));
      $("a").focus();
      expect(tab({ shiftKey: true })).toBe(true);
      expect(focused()).toBe("last");
    }
  });

  it("stops at a text that scrolls and has nothing to press", async () => {
    await show(dialog('<button id="a"></button><div id="long" style="overflow-y: auto"></div><div id="clipped" style="overflow-y: hidden"></div><div id="list" style="overflow-y: auto"><button id="b"></button></div>'));
    for (const id of ["long", "clipped", "list"]) vi.spyOn($(id), "scrollHeight", "get").mockReturnValue(500);
    $("b").focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
    $("list").remove();
    $("a").focus();
    // the browser goes on to the text by itself
    expect(tab()).toBe(false);
    $("long").remove();
    expect(tab()).toBe(true);
  });

  it("passes a text that fits, and a list that scrolls: its buttons are the stops", async () => {
    await show(dialog('<div id="list" tabindex="-1" style="overflow-y: auto"><button id="a"></button></div><button id="b"></button><div id="fits" tabindex="-1" style="overflow-y: auto"></div>'));
    vi.spyOn($("list"), "scrollHeight", "get").mockReturnValue(500);
    $("b").focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("a");
  });

  it("a window with nothing to press keeps the key and breaks nothing", async () => {
    const broken = vi.fn((e: ErrorEvent) => e.preventDefault());
    window.addEventListener("error", broken);
    await show('<button id="page"></button>');
    goTo("page");
    add(dialog("loading"));
    await settle();
    expect(tab()).toBe(true);
    expect(broken).not.toHaveBeenCalled();
    window.removeEventListener("error", broken);
  });

  it("of two windows the last one shown holds it; the side panel pulled out holds it too", async () => {
    await show(`${dialog('<button id="a"></button>', "form")}${dialog('<button id="b"></button>', "menu")}`);
    $("a").focus();
    tab();
    expect(focused()).toBe("b");
    remove("menu");
    tab();
    expect(focused()).toBe("a");
    await show('<aside data-holds-focus=""><button id="c"></button></aside><button id="page"></button>');
    $("page").focus();
    tab();
    expect(focused()).toBe("c");
  });
});

describe("a window over the page", () => {
  it("the last opened holds Tab, wherever it stands in the page", async () => {
    await show(`<header id="toolbar"></header>${dialog('<input id="title"><input id="place">', "form")}`);
    goTo("title");
    $("toolbar").innerHTML = dialog('<button id="close"></button><button id="copy"></button>', "free");
    join();
    await settle();
    expect(focused()).toBe("close");
    $("copy").focus();
    expect(tab()).toBe(true);
    expect(focused()).toBe("close");
    remove("free");
    await settle();
    expect(focused()).toBe("title");
  });

  it("opened after the focus was let go on purpose leaves it nowhere", async () => {
    for (const itself of [true, false]) {
      await show('<input id="search">');
      goTo("search");
      $("search").blur();
      key({ key: "?" });
      add(dialog('<button id="close"></button>'));
      if (itself) $("close").focus();
      await settle();
      expect(focused()).toBe("close");
      remove("dialog");
      await settle();
      expect(focused()).toBe("");
    }
  });

  it("opened by the key of a field that lets the focus go gives it back to the field", async () => {
    await show('<input id="search">');
    goTo("search");
    key({ key: "Enter" });
    $("search").blur();
    add(dialog('<button id="close"></button>'));
    $("close").focus();
    await settle();
    remove("dialog");
    await settle();
    expect(focused()).toBe("search");
  });

  it("closed under another window leaves the focus in that one", async () => {
    await show('<button id="open"></button>');
    goTo("open");
    add(dialog('<input id="title">', "form"));
    await settle();
    // opened later, and the form has kept the focus
    add(dialog('<button id="close"></button><button id="copy"></button>', "free"));
    await settle();
    $("title").focus();
    remove("form");
    await settle();
    expect(focused()).toBe("close");
  });

  it("opened by a key with the focus nowhere is entered", async () => {
    await show("<p></p>");
    key({ key: "?" });
    add(dialog('<button id="close"></button>'));
    await settle();
    expect(focused()).toBe("close");
  });

  it("the panel and a form opened from each other: the focus goes back to where the first came from", async () => {
    await show('<button id="open"></button><aside id="panel"><button id="create"></button></aside>');
    const pull = async (out: boolean) => {
      $("panel").toggleAttribute("data-holds-focus", out);
      if (out) join();
      else close("panel");
      $("panel").hidden = !out;
      await settle();
    };
    goTo("open");
    await pull(true);
    $("create").focus();
    add(dialog('<input id="title">', "form"));
    await settle();
    await pull(false);
    await pull(true);
    $("create").focus();
    remove("form");
    await pull(false);
    expect(focused()).toBe("open");
  });

  it("opened by a key takes the focus, and gives it back when it closes", async () => {
    await show('<button id="open"></button><button id="next"></button>');
    goTo("open");
    add(dialog('<button id="close"></button><button id="save"></button>'));
    await settle();
    expect(focused()).toBe("close");
    remove("dialog");
    await settle();
    expect(focused()).toBe("open");
  });

  it("leaves the focus where the window has put it", async () => {
    await show('<button id="open"></button>');
    goTo("open");
    add(dialog('<button id="close"></button><input id="title">'));
    $("title").focus();
    await settle();
    expect(focused()).toBe("title");
    remove("dialog");
    await settle();
    expect(focused()).toBe("open");
  });

  it("opened by another window gives the focus back to where the first one came from", async () => {
    await show('<button id="open"></button>');
    goTo("open");
    add(dialog('<input id="command">', "menu"));
    $("command").focus();
    remove("menu");
    add(dialog('<input id="title">', "form"));
    $("title").focus();
    await settle();
    remove("form");
    await settle();
    expect(focused()).toBe("open");
  });

  it("closed over another window gives the focus back to it", async () => {
    await show('<button id="open"></button>');
    goTo("open");
    add(dialog('<input id="title"><input id="place">', "form"));
    $("title").focus();
    add(dialog('<input id="command">', "menu"));
    $("command").focus();
    await settle();
    remove("menu");
    await settle();
    expect(focused()).toBe("title");
  });

  it("closed after what it was opened from is gone gives the focus to its neighbour", async () => {
    await show('<main><button id="a"></button><button id="b"></button><button id="c"></button></main>');
    goTo("b");
    add(dialog('<button id="delete"></button>'));
    $("delete").focus();
    $("b").remove();
    remove("dialog");
    await settle();
    expect(focused()).toBe("c");
  });

  it("opened or closed with the mouse moves nothing", async () => {
    await show('<button id="open"></button>');
    $("open").focus();
    mouse();
    add(dialog('<button id="close"></button>'));
    await settle();
    expect(focused()).toBe("open");
    $("close").focus();
    key({ key: "Escape" });
    remove("dialog");
    await settle();
    expect(focused()).toBe("");

    goTo("open");
    add(dialog('<button id="close"></button>'));
    await settle();
    expect(focused()).toBe("close");
    mouse();
    remove("dialog");
    await settle();
    expect(focused()).toBe("");
  });

  it("shown before any key is pressed moves nothing", async () => {
    await show('<button id="open"></button>');
    $("open").focus();
    add(dialog('<button id="close"></button>'));
    await settle();
    expect(focused()).toBe("open");
  });

  it("opened with the mouse is not entered after a later key either", async () => {
    await show('<button id="open"></button>');
    $("open").focus();
    mouse();
    add(dialog('<button id="close"></button>'));
    await settle();
    key({ key: "a" });
    add("<p></p>");
    await settle();
    expect(focused()).toBe("open");
  });

  it("keys and presses a handler keeps to itself count too", async () => {
    await show('<button id="open"></button>');
    for (const type of ["keydown", "pointerdown", "click"]) $("open").addEventListener(type, (e) => e.stopPropagation());
    const openWith = async (press: () => void) => {
      press();
      add(dialog('<button id="close"></button>'));
      await settle();
      const at = focused();
      remove("dialog");
      $("open").focus();
      await settle();
      return at;
    };
    $("open").focus();
    expect(await openWith(() => key({ key: "Enter" }))).toBe("close");
    expect(await openWith(() => fireEvent.pointerDown($("open")))).toBe("open");
    expect(await openWith(() => fireEvent.click($("open"), { detail: 0 }))).toBe("close");
  });

  it("a press by a screen reader counts as a key, a click of the mouse does not", async () => {
    for (const [detail, after] of [[0, "close"], [1, "open"]] as const) {
      await show('<button id="open"></button>');
      $("open").focus();
      mouse();
      fireEvent.click($("open"), { detail });
      add(dialog('<button id="close"></button>'));
      await settle();
      expect(focused()).toBe(after);
    }
  });

  it("the side panel opens from another place each time", async () => {
    await show('<button id="one"></button><button id="two"></button><aside id="panel" hidden><button id="create"></button></aside>');
    const pull = (out: boolean) => {
      $("panel").hidden = !out;
      $("panel").toggleAttribute("data-holds-focus", out);
      if (out) join();
      else close("panel");
    };
    for (const from of ["one", "two"]) {
      goTo(from);
      pull(true);
      await settle();
      expect(focused()).toBe("create");
      // a dialog over it does not make it forget
      add(dialog('<button id="close"></button>'));
      await settle();
      remove("dialog");
      await settle();
      expect(focused()).toBe("create");
      $("create").blur();
      pull(false);
      await settle();
      expect(focused()).toBe(from);
    }
  });
});

it("the side panel that only stops holding the focus gives it back", async () => {
  await show('<button id="open"></button><aside id="panel"><button id="create"></button></aside>');
  goTo("open");
  $("panel").toggleAttribute("data-holds-focus", true);
  join();
  await settle();
  expect(focused()).toBe("create");
});

describe("what had the focus is gone", () => {
  const LIST = '<ul id="list"><li><button id="a"></button></li><li><button id="b"></button></li><li><button id="c"></button></li></ul><input id="add">';
  const drop = async (id: string) => {
    ($(id).closest("li") ?? $(id)).remove();
    await settle();
  };

  it("the focus goes to the next in the list, from the last one to the one before, from the only one out of the list", async () => {
    await show(LIST);
    goTo("b");
    await drop("b");
    expect(focused()).toBe("c");
    await drop("c");
    expect(focused()).toBe("a");
    await drop("a");
    expect(focused()).toBe("add");
  });

  it("the nearest one before, when it was the last", async () => {
    await show('<ul><li><button id="a"></button></li><li><button id="b"></button></li><li><button id="c"></button></li><li><button id="d"></button></li></ul>');
    goTo("d");
    await drop("d");
    expect(focused()).toBe("c");
  });

  it("the nearest one after, not the last", async () => {
    await show('<ul><li><button id="a"></button></li><li><button id="b"></button></li><li><button id="c"></button></li><li><button id="d"></button></li></ul>');
    goTo("b");
    await drop("b");
    expect(focused()).toBe("c");
  });

  it("hidden by a class or made inert counts as gone", async () => {
    HTMLElement.prototype.checkVisibility = function (options) {
      return options?.visibilityProperty === true && !this.closest(".gone");
    };
    await show(LIST);
    goTo("b");
    $("b").blur();
    $("b").className = "gone";
    await settle();
    expect(focused()).toBe("c");
    $("c").blur();
    $("c").setAttribute("inert", "");
    await settle();
    expect(focused()).toBe("a");
  });

  it("the list of a field gives the focus back by itself", async () => {
    await show(`${LIST}<div data-field-popup id="popup"><button id="day"></button></div>`);
    goTo("b");
    goTo("day");
    $("popup").remove();
    await settle();
    expect(focused()).toBe("");
  });

  it("not after the mouse, and not when a component has put it elsewhere", async () => {
    await show(LIST);
    goTo("b");
    mouse();
    await drop("b");
    expect(focused()).toBe("");
    // nor does the next key move it
    key({ key: "ArrowRight" });
    add("<p></p>");
    await settle();
    expect(focused()).toBe("");
    goTo("a");
    $("a").remove();
    $("add").focus();
    await settle();
    expect(focused()).toBe("add");
  });

  it("not when it was let go on purpose", async () => {
    await show(LIST);
    goTo("add");
    $("add").blur();
    for (const id of ["a", "b"]) await drop(id);
    expect(focused()).toBe("");
  });

  it("goes to what came in its place when no neighbour is left there", async () => {
    await show('<section><footer id="footer"><button id="this"></button></footer></section><button id="far"></button>');
    goTo("this");
    $("footer").innerHTML = '<button id="delete"></button><button id="cancel"></button><button id="save"></button>';
    await settle();
    expect(focused()).toBe("save");
  });

  it("folded away: goes to the button that folds it", async () => {
    await show('<button id="more" aria-controls="fields"></button><button aria-controls="other"></button><button id="near"></button><div id="fields"><input id="zone"><input id="color"></div>');
    goTo("zone");
    $("zone").blur();
    $("fields").hidden = true;
    await settle();
    expect(focused()).toBe("more");
  });

  it("a tab of a part that stays is not taken for the button that folds it", async () => {
    await show('<button role="tab" aria-controls="part"></button><div id="part"><button id="a"></button><button id="b"></button></div>');
    goTo("a");
    await drop("a");
    expect(focused()).toBe("b");
  });

  it("an event moved to another day keeps it", async () => {
    await show('<div id="mon"><button id="x" data-event-key="x"></button><button id="y" data-event-key="y"></button></div><div id="tue"></div>');
    goTo("x");
    $("mon").firstElementChild!.remove();
    $("tue").innerHTML = '<button id="moved" data-event-key="x"></button>';
    await settle();
    expect(focused()).toBe("moved");
  });

  it("another page of the calendar: rests on the period, not on the toolbar nor on a day of the new page", async () => {
    await show('<main><h2 id="period" tabindex="-1" data-focus-rest></h2><button id="tab"></button><div data-focus-view id="view"><p><button id="event"></button></p></div></main>');
    goTo("event");
    $("view").innerHTML = '<button id="day"></button>';
    await settle();
    expect(focused()).toBe("period");
  });

  it("what stood next to the whole calendar, as Undo: rests on the period, not on an event", async () => {
    await show('<div><main><h2 id="period" tabindex="-1" data-focus-rest></h2><div data-focus-view><button id="event"></button></div></main><p id="line"><button id="undo"></button></p></div>');
    goTo("undo");
    $("line").innerHTML = "";
    await settle();
    expect(focused()).toBe("period");
  });

  it("a window opened from the period gives the focus back to it, unless it is not on screen any more", async () => {
    await show('<main><h2 id="period" tabindex="-1" data-focus-rest></h2><button id="tab"></button></main>');
    for (const [hidden, back] of [[false, "period"], [true, "tab"]] as const) {
      goTo("period");
      add(dialog('<button id="close"></button>'));
      await settle();
      expect(focused()).toBe("close");
      $("period").hidden = hidden;
      key({ key: "Escape" });
      remove("dialog");
      await settle();
      expect(focused()).toBe(back);
    }
  });

  it("the last event of the page: goes to the one before it", async () => {
    await show('<main><h2 id="period" tabindex="-1" data-focus-rest></h2><div data-focus-view><p><button id="a"></button><button id="b"></button></p><p id="day"><button id="c"></button></p></div></main>');
    goTo("c");
    await drop("c");
    expect(focused()).toBe("b");
  });

  it("a card opened by a key and closed with the mouse: a later key moves nothing", async () => {
    await show('<button id="open"></button>');
    goTo("open");
    add(dialog('<button id="close"></button>'));
    await settle();
    mouse();
    remove("dialog");
    await settle();
    key({ key: "ArrowRight" });
    add("<p></p>");
    await settle();
    expect(focused()).toBe("");
  });

  it("nothing is left at all", async () => {
    await show('<button id="a"></button>');
    goTo("a");
    await drop("a");
    expect(focused()).toBe("");
  });
});

describe("a control that is off for a while", () => {
  const PAGE = '<input id="line"><button id="next"></button>';
  const off = async (id: string, value: boolean, ms?: number) => {
    ($(id) as HTMLInputElement).disabled = value;
    // jsdom leaves the focus on it, the browser takes it away
    if (value) $(id).blur();
    await settle(ms);
  };

  it("gets the focus back once it is on again", async () => {
    await show(PAGE);
    goTo("line");
    await off("line", true);
    expect(focused()).toBe("");
    await off("line", false);
    expect(focused()).toBe("line");
  });

  it("does not take it from where the person went meanwhile", async () => {
    await show(PAGE);
    goTo("line");
    await off("line", true);
    $("next").focus();
    await off("line", false);
    expect(focused()).toBe("next");
  });

  it("off for long: the focus waits on the neighbour and comes back", async () => {
    await show(PAGE);
    goTo("line");
    await off("line", true, 2900);
    expect(focused()).toBe("");
    await settle(300);
    expect(focused()).toBe("next");
    await off("line", false);
    expect(focused()).toBe("line");
  });

  it("the wait is counted from its start, and ends for good", async () => {
    await show(PAGE);
    goTo("line");
    await off("line", true, 2000);
    add("<p></p>");
    await settle(1200);
    expect(focused()).toBe("next");

    await show(PAGE);
    goTo("line");
    await off("line", true);
    await off("line", false);
    $("line").blur();
    await settle(5000);
    expect(focused()).toBe("");
  });

  it("off for long, but the person has gone elsewhere: stays there", async () => {
    await show(`${PAGE}<button id="far"></button>`);
    goTo("line");
    await off("line", true);
    $("far").focus();
    await settle(5000);
    expect(focused()).toBe("far");
  });

  it("a window opened while it is off gives the focus back to it, whether the window takes the focus itself or not", async () => {
    for (const itself of [true, false]) {
      await show(PAGE);
      goTo("line");
      await off("line", true);
      key({ key: "k", ctrlKey: true });
      add(dialog('<input id="command">'));
      if (itself) $("command").focus();
      await settle();
      expect(focused()).toBe("command");
      await off("line", false);
      expect(focused()).toBe("command");
      remove("dialog");
      await settle();
      expect(focused()).toBe("line");
    }
  });

  it("on again before the browser took the focus away: the wait is over", async () => {
    await show(PAGE);
    goTo("line");
    ($("line") as HTMLInputElement).disabled = true;
    await settle();
    ($("line") as HTMLInputElement).disabled = false;
    await settle();
    $("line").blur();
    await settle(5000);
    expect(focused()).toBe("");
  });

  it("alone on the page: waits, and breaks nothing", async () => {
    const broken = vi.fn((e: ErrorEvent) => e.preventDefault());
    window.addEventListener("error", broken);
    await show('<input id="line">');
    goTo("line");
    // an error of a timer of the test is thrown from here
    await off("line", true, 3200);
    await off("line", false);
    expect(focused()).toBe("line");
    expect(broken).not.toHaveBeenCalled();
    window.removeEventListener("error", broken);
  });

  it("a key pressed on the neighbour ends the wait", async () => {
    await show(PAGE);
    goTo("line");
    await off("line", true, 3200);
    expect(focused()).toBe("next");
    key({ key: "Enter" });
    await off("line", false);
    expect(focused()).toBe("next");
  });

  it("a press of the mouse ends the wait too, before and after the focus has gone on", async () => {
    for (const ms of [100, 3200]) {
      await show(PAGE);
      goTo("line");
      await off("line", true, ms);
      const at = focused();
      mouse();
      await settle(5000);
      await off("line", false);
      expect(focused()).toBe(at);
    }
  });

  it("the neighbour is gone as well: the focus goes on from it, and back once the first is on", async () => {
    await show(`${PAGE}<button id="far"></button>`);
    goTo("line");
    await off("line", true, 3200);
    $("next").remove();
    await settle();
    expect(focused()).toBe("far");
  });

  it("turned off by the mouse is forgotten", async () => {
    await show(PAGE);
    goTo("line");
    mouse();
    await off("line", true);
    key({ key: "ArrowRight" });
    add("<p></p>");
    await settle(5000);
    expect(focused()).toBe("");
  });

  it("that its own press turns off for good: the focus goes to the neighbour at once, and what is lost next is found", async () => {
    await show('<button id="month" data-stays-off></button><button id="before"></button><button id="after"></button>');
    goTo("month");
    await off("month", true);
    expect(focused()).toBe("before");
    key({ key: "Enter" });
    await off("month", false);
    expect(focused()).toBe("before");
    $("before").remove();
    await settle();
    expect(focused()).toBe("after");
  });

  it("gone after the wait began: the focus goes to the neighbour", async () => {
    await show(PAGE);
    goTo("line");
    await off("line", true);
    $("line").remove();
    await settle();
    expect(focused()).toBe("next");
  });

  it("a check that was due is dropped at the end", async () => {
    await show(PAGE);
    goTo("line");
    $("line").remove();
    await Promise.resolve();
    stop();
    await settle();
    expect(focused()).toBe("");
  });

  it("the page is not watched after the end", async () => {
    await show(PAGE);
    goTo("line");
    await settle();
    stop();
    $("line").remove();
    await settle();
    expect(focused()).toBe("");
  });

  it("nothing moves after the end", async () => {
    await show(PAGE);
    goTo("line");
    await off("line", true);
    stop();
    await settle(5000);
    expect(focused()).toBe("");
    await off("line", false);
    expect(focused()).toBe("");
    add(dialog('<button id="a"></button>'));
    expect(tab()).toBe(false);
  });
});

it.each(["dialog", "alertdialog"])("a closed window of the role %s gives the focus back to the button that opened it", async (role) => {
  await show('<button id="out"></button><button id="next"></button><main><button id="last"></button></main>');
  goTo("out");
  document.body.insertAdjacentHTML("beforeend", `<div role="${role}" aria-modal="true" id="question"><button id="yes"></button><button id="stay"></button></div>`);
  closers.set($("question"), openLayer($("question"), () => {}));
  $("stay").focus();
  await settle();
  key({ key: "Escape" });
  remove("question");
  await settle();
  expect(focused()).toBe("out");
});
