// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, scopeBind, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { $opened, deleteClicked, eventOpened, loadSeriesFx, scopeChosen } from "@/model/editor";
import { eventsChanged } from "@/model/events";
import { $query, queryChanged, searchFocusRequested, searchFx, searchRequested } from "@/model/search";
import "@/model/deletions-send";
import { undoClicked, undoDismissed, undoTimerFx } from "@/model/undo-bar";
import { $cursor, $view } from "@/model/view";
import * as bridge from "@/shared/api/bridge";
import { onEventsChanged } from "@/shared/api/changes";
import type { CalendarEvent } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { formatShortDate, formatTime } from "@/shared/lib/date";
import { appScope, event, ME, renderIn, WORK, WORK_CAL } from "./app-scope.test-utils";
import { openLayer } from "./layers";
import { Search } from "./Search";

vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof bridge>()), googleRequest: vi.fn(), mineWrite: async () => {} }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  setLang("en");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLang("ru");
});

type Found = { results: CalendarEvent[]; failed?: string[] } | Error | "pending";

const dentist = event({ title: "Dentist", start: new Date(2026, 11, 3, 16), end: new Date(2026, 11, 3, 17) });
const trip = event({ key: "t", id: "t", title: "Trip to Gdynia", allDay: true, start: new Date(2026, 11, 20), end: new Date(2026, 11, 22) });
const lunch = event({ key: "l", id: "l", title: "Lunch", start: new Date(2026, 11, 1, 13), end: new Date(2026, 11, 1, 14) });

const show = async (answers: Found[] = [{ results: [dentist, trip] }]) => {
  const search = vi.fn(async ({ id }: { query: string; id: number }) => {
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer === "pending") return new Promise(() => {});
    if (answer instanceof Error) throw { kind: "network", message: answer.message };
    return { id, results: answer?.results ?? [], failed: answer && "failed" in answer ? (answer.failed ?? []) : [] };
  });
  const scope: Scope = await appScope({ handlers: [[searchFx, search]] });
  renderIn(scope, <Search />);
  return { scope, search };
};

/** what a screen reader is told */
const said = () => document.querySelector("[aria-live=polite]") as HTMLElement;
const box = () => screen.getByRole("combobox", { name: "Search events" }) as HTMLInputElement;
const type = async (text: string) => {
  fireEvent.change(box(), { target: { value: text } });
  await act(async () => void vi.advanceTimersByTime(350));
};

describe("search", () => {
  it("the field invites with its shortcut and doesn't spell-check", async () => {
    await show();
    expect(box().placeholder).toBe("Search (Ctrl+F)");
    expect(box().getAttribute("spellcheck")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("searches after a pause in typing, once", async () => {
    const { search } = await show();
    fireEvent.change(box(), { target: { value: "den" } });
    act(() => void vi.advanceTimersByTime(349));
    fireEvent.change(box(), { target: { value: "dent" } });
    act(() => void vi.advanceTimersByTime(349));
    expect(search).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(1));
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][0].query).toBe("dent");
  });

  it("results show the date, the time of a timed event and the title", async () => {
    await show();
    await type("dentist");
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      `${formatShortDate(dentist.start)}, ${formatTime(dentist.start)}Dentist`,
      `${formatShortDate(trip.start)}Trip to Gdynia`,
    ]);
    expect(options[0].style.getPropertyValue("--c")).not.toBe("");
  });

  it("a result opens its day and its card, and the search closes", async () => {
    const { scope } = await show();
    await type("trip");
    box().focus();
    fireEvent.click(screen.getByRole("option", { name: /Trip/ }));
    expect(scope.getState($view)).toBe("day");
    expect(scope.getState($cursor)).toEqual(new Date(2026, 11, 20));
    expect(scope.getState($opened)?.key).toBe("t");
    expect(scope.getState($query)).toBe("");
    expect(document.activeElement).not.toBe(box());
  });

  it("Enter opens the first result; with none it does nothing", async () => {
    const { scope } = await show([{ results: [dentist] }, { results: [] }]);
    await type("dentist");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(scope.getState($opened)?.title).toBe("Dentist");
    await type("zzz");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(scope.getState($query)).toBe("zzz");
  });

  it("the first result is chosen, arrows go round the results and Enter opens the chosen one", async () => {
    const scrolled: [string | null, unknown][] = [];
    Element.prototype.scrollIntoView = function (this: Element, where) {
      scrolled.push([this.textContent, where]);
    };
    const { scope } = await show();
    await type("den");
    const chosen = () => screen.getByRole("option", { selected: true });
    const key = (k: string) => fireEvent.keyDown(box(), { key: k });
    const followed = () => expect(document.getElementById(box().getAttribute("aria-activedescendant") as string)).toBe(chosen());
    expect(chosen().textContent).toContain("Dentist");
    followed();
    expect(key("ArrowDown")).toBe(false);
    expect(chosen().textContent).toContain("Trip");
    expect(chosen().className).toContain("active");
    expect(screen.getByRole("option", { selected: false }).className).not.toContain("active");
    followed();
    key("ArrowDown");
    expect(chosen().textContent).toContain("Dentist");
    expect(key("ArrowUp")).toBe(false);
    expect(chosen().textContent).toContain("Trip");
    expect(scrolled.map(([row, where]) => [row?.includes("Trip"), where])).toEqual([true, false, true].map((trips) => [trips, { block: "nearest" }]));
    key("Enter");
    expect(scope.getState($opened)?.key).toBe("t");
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  it("a text put in by the command menu starts from the first result too", async () => {
    const { scope } = await show();
    await type("den");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    act(() => void allSettled(queryChanged, { scope, params: "trip" }));
    await act(async () => void vi.advanceTimersByTime(350));
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Dentist");
  });

  it("the mouse chooses by hovering and leaves the focus in the field; other text starts from the first result", async () => {
    await show();
    await type("den");
    const trips = screen.getByRole("option", { name: /Trip/ });
    fireEvent.mouseMove(trips);
    expect(trips.getAttribute("aria-selected")).toBe("true");
    expect(fireEvent.mouseDown(trips)).toBe(false);
    expect(trips.tabIndex).toBe(-1);
    await type("dent");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Dentist");
  });

  it("a screen reader hears how many results there are, and whether the list is open", async () => {
    await show([{ results: [dentist, trip] }, new Error("No internet")]);
    const status = said();
    expect(status.textContent).toBe("");
    expect(screen.queryByText("Nothing found")).toBeNull();
    expect([box().getAttribute("aria-expanded"), box().getAttribute("aria-controls"), box().getAttribute("aria-activedescendant")]).toEqual(["false", null, null]);
    await type("den");
    expect(status.textContent).toBe("Results: 2");
    expect(box().getAttribute("aria-expanded")).toBe("true");
    expect(box().getAttribute("aria-controls")).toBe("search-list");
    expect(screen.getByRole("listbox", { name: "Search events" }).id).toBe("search-list");
    expect(screen.queryByText("Nothing found")).toBeNull();
    await type("dent");
    // the alert says it
    expect(status.textContent).toBe("");
  });

  it("arrows with no results do nothing, and when the chosen one is no longer found the first is", async () => {
    const { scope } = await show([{ results: [] }, { results: [dentist, trip] }, { results: [dentist, lunch] }]);
    await type("zzz");
    expect(fireEvent.keyDown(box(), { key: "ArrowDown" })).toBe(false);
    expect(box().hasAttribute("aria-activedescendant")).toBe(false);
    // the same text searched again
    const again = () => act(async () => void allSettled(searchRequested, { scope }));
    await again();
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Dentist");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    await again();
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Dentist");
  });

  it("the chosen one stays chosen when a calendar that answers later puts its events above it", async () => {
    const { scope } = await show([{ results: [dentist, trip] }, { results: [lunch, dentist, trip] }]);
    await type("den");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    await act(async () => void allSettled(searchRequested, { scope }));
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("Trip");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(scope.getState($opened)?.key).toBe("t");
  });

  it("Esc clears and leaves the search; other keys don't", async () => {
    const { scope } = await show();
    await type("dentist");
    box().focus();
    fireEvent.keyDown(box(), { key: "a" });
    expect(scope.getState($query)).toBe("dentist");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(scope.getState($query)).toBe("");
    expect(document.activeElement).not.toBe(box());
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("nothing found says so; a new search of the same text says it is searching", async () => {
    await show([{ results: [] }, "pending"]);
    await type("zzz");
    // on screen and to a screen reader
    const both = () => [said().textContent, screen.getByText(/./, { selector: "[aria-hidden=true]" }).textContent];
    expect(both()).toEqual(["Nothing found", "Nothing found"]);
    expect(screen.queryByRole("listbox")).toBeNull();
    await type("zzz ");
    expect(both()).toEqual(["Searching…", "Searching…"]);
  });

  it("a failed search says why instead of 'nothing found'", async () => {
    await show([new Error("No internet")]);
    await type("dentist");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't search: No internet");
    expect(screen.queryByText("Nothing found")).toBeNull();
  });

  it("calendars that didn't answer are named above the results", async () => {
    await show([{ results: [dentist], failed: ["Work"] }]);
    await type("dentist");
    expect(screen.getByRole("alert").textContent).toBe("Some calendars didn't respond: Work");
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("blank text shows no results", async () => {
    await show();
    await type("dentist");
    fireEvent.change(box(), { target: { value: "   " } });
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("getting to the search", () => {
  it("Ctrl+F and / jump to it and select the text; the page doesn't search itself", async () => {
    await show();
    fireEvent.change(box(), { target: { value: "old" } });
    const select = vi.spyOn(box(), "select");
    expect(fireEvent.keyDown(document.body, { key: "f", code: "KeyF", ctrlKey: true })).toBe(false);
    expect(document.activeElement).toBe(box());
    expect(select).toHaveBeenCalledTimes(1);
    box().blur();
    expect(fireEvent.keyDown(document.body, { key: "/" })).toBe(false);
    expect(document.activeElement).toBe(box());
  });

  it("/ typed in a field stays there; F without Ctrl or other keys do nothing", async () => {
    await show();
    const other = document.createElement("textarea");
    document.body.append(other);
    other.focus();
    expect(fireEvent.keyDown(other, { key: "/" })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: "f", code: "KeyF" })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: "g", code: "KeyG", ctrlKey: true })).toBe(true);
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("under an open window Ctrl+F and / leave the focus there, and the page still doesn't search itself", async () => {
    await show();
    const close = openLayer(document.body.appendChild(document.createElement("div")), () => {});
    expect(fireEvent.keyDown(document.body, { key: "/" })).toBe(false);
    expect(fireEvent.keyDown(document.body, { code: "KeyF", key: "f", ctrlKey: true })).toBe(false);
    close();
    expect(document.activeElement).not.toBe(box());
  });

  it("Ctrl+F works even from another field", async () => {
    await show();
    const other = document.createElement("input");
    document.body.append(other);
    other.focus();
    fireEvent.keyDown(other, { key: "f", code: "KeyF", ctrlKey: true });
    expect(document.activeElement).toBe(box());
    other.remove();
  });

  it("the command menu's Search moves here; not after the field is gone", async () => {
    await show();
    act(() => searchFocusRequested());
    expect(document.activeElement).toBe(box());
    box().blur();
    cleanup();
    act(() => searchFocusRequested());
    expect(document.activeElement).toBe(document.body);
  });

  it("once gone, Ctrl+F is the browser's again", async () => {
    await show();
    cleanup();
    expect(fireEvent.keyDown(document.body, { key: "f", code: "KeyF", ctrlKey: true })).toBe(true);
  });
});

describe("a deleted event", () => {
  const lesson = (day: number) =>
    event({
      key: `y${day}`,
      id: `y${day}`,
      title: `Yoga ${day}`,
      recurring: true,
      recurringEventId: "y",
      start: new Date(2027, 0, day, 7),
      end: new Date(2027, 0, day, 8),
      originalStart: { dateTime: new Date(2027, 0, day, 7).toISOString() },
    });
  const series = { id: "y", recurrence: ["RRULE:FREQ=WEEKLY"], start: { dateTime: lesson(4).start.toISOString() }, end: { dateTime: lesson(4).end.toISOString() } };
  /** refused: the calendars Google lets nothing be deleted in */
  const searchOf = async (results: CalendarEvent[], { refused = [] as string[], answered = Promise.resolve() } = {}) => {
    const google = vi.mocked(bridge.googleRequest).mockReset();
    google.mockImplementation(async (account, method, path) => {
      const id = path.split("/").at(-1);
      const day = /^y(\d+)$/.exec(id ?? "")?.[1];
      if (method === "GET") return (id === series.id ? series : { id, ...(day ? { recurringEventId: "y", originalStartTime: lesson(Number(day)).originalStart } : {}) }) as never;
      if (refused.includes(account)) throw { kind: "google", status: 403, message: "Forbidden" };
      return null as never;
    });
    const changes = () => google.mock.calls.filter(([, method]) => method !== "GET");
    const search = vi.fn(({ id }: { id: number }) => answered.then(() => ({ id, results, failed: [] })));
    const scope = await appScope({
      handlers: [[searchFx, search], [loadSeriesFx, () => new Promise(() => {})], [undoTimerFx, () => -1]],
    });
    onTestFinished(onEventsChanged(scopeBind(eventsChanged, { scope })));
    renderIn(scope, <Search />);
    const remove = (e: CalendarEvent, following = false) =>
      act(async () => {
        const [open, askToDelete, choose] = [scopeBind(eventOpened, { scope }), scopeBind(deleteClicked, { scope }), scopeBind(scopeChosen, { scope })];
        open(e);
        askToDelete();
        if (following) choose("following");
      });
    const press = (button: typeof undoClicked) => () => act(async () => scopeBind(button, { scope })());
    const sendNow = async () => {
      await press(undoDismissed)();
      await act(async () => vi.waitFor(() => expect(changes()).not.toEqual([])));
      await act(async () => {});
    };
    return { search, changes, remove, undo: press(undoClicked), sendNow };
  };
  const titles = () => screen.queryAllByRole("option").map((o) => o.lastElementChild?.textContent);

  it("is not found", async () => {
    const { remove, changes } = await searchOf([dentist, trip]);
    await remove(dentist);
    await type("den");
    expect(titles()).toEqual(["Trip to Gdynia"]);
    expect(changes()).toEqual([]);
  });

  it("leaves the open results, and Undo puts it back in its place without asking Google again", async () => {
    const { remove, undo, search } = await searchOf([dentist, trip]);
    await type("den");
    expect(titles()).toEqual(["Dentist", "Trip to Gdynia"]);
    await remove(dentist);
    expect(titles()).toEqual(["Trip to Gdynia"]);
    await undo();
    expect(titles()).toEqual(["Dentist", "Trip to Gdynia"]);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("this and following: the earlier days are found, the later ones are not", async () => {
    const { remove } = await searchOf([lesson(4), lesson(11), lesson(18)]);
    await remove(lesson(11), true);
    await type("yoga");
    expect(titles()).toEqual(["Yoga 4"]);
  });

  it("the copy of the meeting in another account is not found either", async () => {
    const copy = event({ key: "w", id: "w", calendarId: WORK_CAL, account: WORK });
    const { remove } = await searchOf([copy, trip]);
    await remove({ ...dentist, alsoIn: [{ calendarId: WORK_CAL, id: "w", own: true }] });
    await type("den");
    expect(titles()).toEqual(["Trip to Gdynia"]);
  });

  it("does not come back into the open results once Google has deleted it", async () => {
    const { remove, sendNow, search } = await searchOf([lesson(4), lesson(11), lesson(18)]);
    await type("yoga");
    await remove(lesson(11), true);
    await sendNow();
    expect(titles()).toEqual(["Yoga 4"]);
    expect(search).toHaveBeenCalledTimes(1);
  });

  it("is not in an answer Google gave before the deletion and that comes after it", async () => {
    let answer = () => {};
    const { remove, sendNow } = await searchOf([dentist, trip], { answered: new Promise((done) => (answer = done)) });
    await type("den");
    await remove(dentist);
    await sendNow();
    await act(async () => answer());
    expect(titles()).toEqual(["Trip to Gdynia"]);
  });

  it("does not come back when Google refused only its copy in another account", async () => {
    const { remove, sendNow } = await searchOf([dentist, trip], { refused: [WORK] });
    await type("den");
    await remove({ ...dentist, alsoIn: [{ calendarId: WORK_CAL, id: "w", own: true }] });
    await sendNow();
    expect(titles()).toEqual(["Trip to Gdynia"]);
  });

  it("does not come back when a space is typed after the same text", async () => {
    const { remove, sendNow } = await searchOf([dentist, trip]);
    await type("den");
    await remove(dentist);
    await sendNow();
    fireEvent.change(box(), { target: { value: "den " } });
    expect(titles()).toEqual(["Trip to Gdynia"]);
  });

  it("the same invitation in the calendar of someone else stays", async () => {
    const theirs = { ...dentist, key: "theirs", title: "Dentist of Ann", calendarId: `${WORK}\u0000ann@example.com`, account: WORK };
    const { remove, sendNow } = await searchOf([dentist, theirs]);
    await type("den");
    await remove(dentist);
    await sendNow();
    expect(titles()).toEqual(["Dentist of Ann"]);
  });

  it("is found again when it was brought back in Google since", async () => {
    const { remove, sendNow } = await searchOf([dentist, trip]);
    await remove(dentist);
    await sendNow();
    await type("den");
    expect(titles()).toEqual(["Dentist", "Trip to Gdynia"]);
  });

  it("stays out of the open results when Google refused to delete it: it is still deleted here", async () => {
    const { remove, sendNow } = await searchOf([dentist, trip], { refused: [ME] });
    await type("den");
    await remove(dentist);
    expect(titles()).toEqual(["Trip to Gdynia"]);
    await sendNow();
    expect(titles()).toEqual(["Trip to Gdynia"]);
  });
});
