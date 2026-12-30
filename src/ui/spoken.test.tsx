// @vitest-environment jsdom
// What a screen reader is told where the screen itself says nothing or says it to the eyes only.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { allSettled } from "effector";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { $status, fetchStatusFx, signOutClicked, signOutFx } from "@/model/auth";
import { fetchCalendarsFx } from "@/model/calendars";
import { draftOpened, eventOpened, saveFx } from "@/model/editor";
import { rereadRequested } from "@/model/events";
import { $savedTitle } from "@/model/saved";
import { narrowChanged, sidebarToggled } from "@/model/sidebar";
import { $now, $today, dateSelected, viewChanged } from "@/model/view";
import type { EventDraft } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import type { ViewMode } from "@/shared/lib/date";
import { appScope, CALENDARS, event, ME, MINE, renderIn, type AppSetup } from "./app-scope.test-utils";
import { ConfirmButton } from "./ConfirmButton";
import { EventEditor } from "./EventEditor";
import { MonthView } from "./MonthView";
import { ScheduleView } from "./ScheduleView";
import { Sidebar } from "./Sidebar";
import { TimeGrid } from "./TimeGrid";
import { Toolbar } from "./Toolbar";
import { UpdateButton } from "./UpdateButton";
import { $updateVersion } from "@/model/update";
import "@/model/deletions-send"; // a sign-out goes through it

vi.hoisted(() => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
  window.ResizeObserver ??= class {
    observe() {}
    disconnect() {}
  } as never;
  Object.defineProperty(document, "fonts", { value: new EventTarget(), configurable: true });
});

// Wednesday, November 11, 2026
const NOW = new Date(2026, 10, 11, 12);
const TODAY = "Wednesday, November 11, 2026";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  setLang("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLang("ru");
});

const at = async (view: ViewMode, ui: ReactNode, setup: AppSetup = {}, cursor = new Date(2026, 10, 11)) => {
  const scope = await appScope({ events: [event()], ...setup, values: [[$now, NOW], [$today, new Date(2026, 10, 11)], ...(setup.values ?? [])] });
  void allSettled(viewChanged, { scope, params: view });
  void allSettled(dateSelected, { scope, params: cursor });
  await act(async () => {});
  return { scope, ...renderIn(scope, ui) };
};
const told = () => [...document.querySelectorAll('[aria-live="polite"]')].map((el) => el.textContent).filter(Boolean);
const draft: EventDraft = { calendarId: MINE, title: "Lunch", allDay: false, startDate: "2026-11-19", endDate: "2026-11-19", startTime: "12:00", endTime: "13:00", location: "", description: "", recurrence: [] };

it.each([["week", <TimeGrid key="w" />], ["month", <MonthView key="m" />]] as const)("%s: a day is named in full, today is marked, and an event stands in the group of its day", async (view, ui) => {
  await at(view, ui);
  expect(screen.getAllByRole("button", { current: "date" }).map((b) => b.getAttribute("aria-label"))).toEqual([TODAY]);
  expect(screen.getByRole("button", { name: "Thursday, November 12, 2026" }).hasAttribute("aria-current")).toBe(false);
  const groups = screen.getAllByRole("group", { name: TODAY });
  expect(groups.flatMap((group) => within(group).queryAllByRole("button", { name: /Dentist/ }))).toHaveLength(1);
});

it("the all-day events of a week stand in the groups of their days, the hours in one named after the period", async () => {
  await at("week", <TimeGrid />, { events: [event({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12) })] });
  const [allDay] = screen.getAllByRole("group", { name: TODAY });
  expect(within(allDay).getByRole("button", { name: "Dentist" })).toBeTruthy();
  expect(screen.getByRole("group", { name: /\b8\D+14\b/ })).toBeTruthy();
});

it("Schedule: an event stands in the group of its day", async () => {
  await at("agenda", <ScheduleView />);
  expect(within(screen.getByRole("group", { name: /11/ })).getByRole("button", { name: /Dentist/ })).toBeTruthy();
});

it("the small month: full dates, today and the open day are marked, a turn of the page is told", async () => {
  await at("day", <Sidebar />, {}, new Date(2026, 10, 12));
  const mark = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-current");
  expect([TODAY, "Thursday, November 12, 2026", "Friday, November 13, 2026"].map(mark)).toEqual(["date", "true", null]);
  fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  expect(told()).toContain("December 2026");
  cleanup();
  await at("day", <Sidebar />);
  expect(mark(`${TODAY}, Today`)).toBe("true");
});

it("the side panel holds the focus only while it is pulled out over the calendar", async () => {
  const { scope } = await at("week", <Sidebar />);
  const holds = () => document.getElementById("sidebar")?.dataset.holdsFocus;
  expect(holds()).toBeUndefined();
  await act(() => allSettled(narrowChanged, { scope, params: true }));
  expect(holds()).toBeUndefined();
  await act(() => allSettled(sidebarToggled, { scope }));
  expect(holds()).toBe("");
});

it("the period is told after a turn; Refresh tells of its loading and of the time, not of a failure, a reading by itself of nothing", async () => {
  const answer = { calendars: CALENDARS, failed: [], lost: [] };
  let reading: { done: (value: unknown) => void; fail: (e: unknown) => void } | null = null;
  let slow = false;
  const { scope } = await at("week", <Toolbar />, {
    handlers: [[fetchCalendarsFx, () => (slow ? new Promise((done, fail) => (reading = { done, fail })) : answer)]],
  });
  slow = true;
  const period = screen.getByRole("heading", { level: 2 });
  // the focus rests there, and Tab passes it
  expect(period.tabIndex).toBe(-1);
  expect(period.getAttribute("aria-live")).toBe("polite");
  expect(told()).toEqual([period.textContent]);
  const refresh = screen.getByRole("button", { name: "Refresh" });
  const press = () => act(async () => void fireEvent.click(refresh));
  vi.setSystemTime(new Date(2026, 10, 11, 12, 5));
  await press();
  expect(told()).toEqual([period.textContent, "Loading…"]);
  slow = false;
  await act(async () => reading!.done(answer));
  await act(() => allSettled(rereadRequested, { scope }));
  await waitFor(() => expect(told()[1]).toMatch(/^Updated /));
  fireEvent.blur(refresh);
  expect(told()).toEqual([period.textContent]);
  // the bar above the calendar tells of a failure
  slow = true;
  await press();
  await act(async () => reading!.fail({ kind: "network", message: "offline" }));
  expect(told()).toEqual([period.textContent]);
});

it("a button that asks tells its question and forgets it after Esc", () => {
  const onConfirm = vi.fn();
  renderIn({} as never, <ConfirmButton label="Delete" question="Delete?" onConfirm={onConfirm} className="plain" askingClassName="red" />);
  expect(told()).toEqual([]);
  expect(screen.getByRole("button").className).toBe("plain");
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("button").className).toBe("plain red");
  fireEvent.blur(screen.getByRole("button"));
  expect(told()).toEqual([]);
  fireEvent.click(screen.getByRole("button"));
  expect(told()).toEqual(["Delete?"]);
  fireEvent.keyDown(screen.getByRole("button"), { key: "Escape" });
  expect(told()).toEqual([]);
  expect(onConfirm).not.toHaveBeenCalled();
  for (let press = 0; press < 2; press++) fireEvent.click(screen.getByRole("button"));
  expect(onConfirm).toHaveBeenCalledOnce();
  expect(told()).toEqual([]);
});

it("the title of a saved event is kept for the words about it, until the next save and the sign-out", async () => {
  const save = async () => ({});
  const scope = await appScope({ accounts: [ME, "other@example.com"], handlers: [[saveFx, save]] });
  expect(scope.getState($savedTitle)).toBeNull();
  await allSettled(saveFx, { scope, params: { draft, scope: "this" } });
  expect(scope.getState($savedTitle)).toBe("Lunch");
  void allSettled(saveFx, { scope, params: { draft, scope: "this" } });
  expect(scope.getState($savedTitle)).toBeNull();
  await allSettled(scope);
  await allSettled(signOutClicked, { scope, params: ME });
  expect(scope.getState($savedTitle)).toBeNull();
});

it("an event saved while its account signs out is forgotten once that is done", async () => {
  let signedOut = () => {};
  const scope = await appScope({ handlers: [[saveFx, async () => ({})], [signOutFx, () => new Promise<void>((done) => (signedOut = done))]] });
  const leaving = allSettled(signOutClicked, { scope, params: ME });
  void allSettled(saveFx, { scope, params: { draft, scope: "this" } });
  await vi.waitFor(() => expect(scope.getState($savedTitle)).toBe("Lunch"));
  signedOut();
  await leaving;
  expect(scope.getState($savedTitle)).toBeNull();
});

it("an event saved right after the sign-out, before the accounts are read again, is forgotten with them", async () => {
  let read = () => {};
  const scope = await appScope({
    handlers: [[saveFx, async () => ({})], [signOutFx, async () => {}], [fetchStatusFx, () => new Promise((done) => (read = () => done({ clientSource: "build", accounts: [] })))]],
  });
  const leaving = allSettled(signOutClicked, { scope, params: ME });
  await vi.waitFor(() => expect(scope.getState(signOutFx.pending)).toBe(false));
  void allSettled(saveFx, { scope, params: { draft, scope: "this" } });
  await vi.waitFor(() => expect(scope.getState($savedTitle)).toBe("Lunch"));
  read();
  await leaving;
  expect(scope.getState($savedTitle)).toBeNull();
});

it("an event saved after the sign-out of its account is not told, also with another account left", async () => {
  let answer = () => {};
  const scope = await appScope({ handlers: [[saveFx, () => new Promise((done) => (answer = () => done({})))], [signOutFx, async () => {}]] });
  const saving = allSettled(saveFx, { scope, params: { draft, scope: "this" } });
  void allSettled($status, { scope, params: { clientSource: "build", accounts: [{ email: "other@example.com", signedIn: true, features: [] }] } });
  answer();
  await saving;
  expect(scope.getState($savedTitle)).toBeNull();
});

it("a card says its event and time when it opens, a form does not", async () => {
  const said = () => (screen.getByRole("dialog").getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent);
  const { scope } = await at("week", <EventEditor />);
  await act(() => allSettled(eventOpened, { scope, params: event() }));
  expect(said()).toEqual(["Dentist", expect.stringContaining(TODAY)]);
  await act(() => allSettled(draftOpened, { scope, params: draft }));
  expect(screen.getByRole("dialog").hasAttribute("aria-describedby")).toBe(false);
});

it("the question about an update says what will happen", async () => {
  await at("week", <UpdateButton />, { values: [[$updateVersion, "9.9.9"]] });
  fireEvent.click(screen.getByRole("button", { name: "Update" }));
  const question = screen.getByRole("dialog", { name: "Update Calm Calendar?" });
  expect(document.getElementById(question.getAttribute("aria-describedby") as string)?.textContent).toMatch(/^The app will close/);
});

it("the field of a date and of a time tells the key that opens its calendar and its list", async () => {
  const { scope } = await at("week", <EventEditor />);
  await act(() => allSettled(draftOpened, { scope, params: draft }));
  for (const name of ["Start date", "Start time"]) expect(screen.getByRole("textbox", { name }).getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowDown");
});
