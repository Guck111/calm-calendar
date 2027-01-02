// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled } from "effector";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { connectionChanged, offlineText } from "@/model/connection";
import type { Deletion } from "@/model/deletion";
import { $deletions, $waiting, deletionChosen, readMineFx } from "@/model/deletions";
import { $sending } from "@/model/deletions-send";
import { minuteTicked } from "@/model/view";
import type { KeptChange } from "@/shared/api/kept-changes";
import { setLang } from "@/shared/i18n";
import { appScope, MINE, renderIn, WORK_CAL } from "./app-scope.test-utils";
import { StateBar } from "./StateBar";

vi.mock("@/shared/api/bridge", async (real) => ({ ...(await real<object>()), ...(await import("@/shared/api/mine.test-utils")).mineOn(new Map()) }));
class NoResize { observe() {} disconnect() {} }
beforeEach(() => {
  setLang("en");
  vi.stubGlobal("ResizeObserver", NoResize);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLang("ru");
});

const at = Date.UTC(2026, 10, 13, 15);
const deletion = (id: string, title: string, state: "waiting" | "needs_you", more: Partial<Deletion> = {}): Deletion =>
  ({ id, kind: "delete", scope: "this", before: { title, from: { at }, until: at + 3_600_000 }, copies: [{ calendarId: MINE, id, state }], ...more });
const refused = (id: string, title: string) => deletion(id, title, "needs_you");
const ended = (id: string, title: string) => deletion(id, title, "waiting", { over: { at: Date.now(), why: "series" } });

const show = async (deletions: Deletion[], sending: string[] = []) => {
  const scope = await appScope({ values: [[$waiting, deletions.map((one) => ({ deletion: one, isKept: true }))], [$sending, sending]] });
  renderIn(scope, <StateBar />);
  return scope;
};
const bar = () => screen.getByRole("status");
const open = () => fireEvent.click(within(bar()).getByRole("button", { name: "Show" }));
const list = () => screen.getByRole("dialog");
const press = async (name: RegExp) => act(async () => void fireEvent.click(within(list()).getByRole("button", { name })));

it("is not there with nothing to tell", async () => {
  await show([]);
  expect([bar().textContent, bar().className]).toEqual(["", ""]);
});

it("names a change the end of the app cut off, and its row goes with its cross", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const change: KeptChange = { id: "c", kind: "change", title: "Dentist", from: { at }, calendarId: MINE, eventId: "e" };
  const scope = await appScope({ handlers: [[readMineFx, async () => ({ deletions: [], changes: [change] })]] });
  await allSettled(readMineFx, { scope });
  renderIn(scope, <StateBar />);
  await act(async () => void vi.advanceTimersByTime(10_000));
  expect(bar().textContent).toMatch(/^“Dentist”, .+: the app closed before Google answered\. The change may not have arrived: look in the calendar before you make it againShow$/);
  open();
  expect(list().getAttribute("aria-label")).toBe("Check in the calendar");
  await press(/^Close: “Dentist”/);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it.each(["pointerDown", "keyDown"] as const)("the days of such a line begin with the first %s in the window, and not in the tray, where there is none", async (press) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"], now: at });
  onTestFinished(() => void vi.useRealTimers());
  const change: KeptChange = { id: "c", kind: "change", title: "Dentist", from: { at }, calendarId: MINE, eventId: "e" };
  const scope = await appScope({ handlers: [[readMineFx, async () => ({ deletions: [], changes: [change] })]] });
  await allSettled(readMineFx, { scope });
  renderIn(scope, <StateBar />);
  await act(async () => void vi.advanceTimersByTime(10_000));
  const in8Days = async () => {
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60_000);
    await act(async () => void (await allSettled(minuteTicked, { scope, params: new Date() })));
    return bar().textContent;
  };
  expect(await in8Days()).toContain("Dentist");
  await act(async () => void fireEvent[press](document.body));
  expect(await in8Days()).toBe("");
});

it("is one bar with and without a network", async () => {
  const scope = await show([refused("d", "Dentist")]);
  expect(bar().textContent).toBe("Not sent: 1Google didn't allow deleting: DentistShow");
  const since = new Date(2026, 10, 11, 9, 5).getTime();
  await act(() => allSettled(connectionChanged, { scope, params: since }));
  expect(bar().textContent).toBe(`${offlineText(since)}Not sent: 1Google didn't allow deleting: DentistShowRetry`);
});

it("gives an event back from its row, and the list closes with the last one", async () => {
  const scope = await show([refused("d", "Dentist"), refused("l", "Lunch")]);
  open();
  expect(within(list()).getAllByRole("listitem")).toHaveLength(2);
  await press(/^Restore: Dentist, /);
  expect(scope.getState($deletions).map(({ id }) => id)).toEqual(["l"]);
  await press(/^Restore: Lunch, /);
  expect([scope.getState($deletions), screen.queryByRole("dialog"), bar().textContent]).toEqual([[], null, ""]);
  // the next one does not open the list
  await act(() => allSettled(deletionChosen, { scope, params: refused("w", "Walk") }));
  expect([bar().textContent, screen.queryByRole("dialog")]).toEqual(["Not sent: 1Google didn't allow deleting: WalkShow", null]);
});

it("closes the note of one that ended", async () => {
  await show([ended("d", "Dentist"), ended("l", "Lunch")]);
  expect(bar().textContent).toBe("Not deleted: 2Show");
  open();
  expect(list().getAttribute("aria-label")).toBe("Deletions");
  await press(/^Close: “Dentist”/);
  expect(bar().textContent).toBe("“Lunch” wasn't deleted: it was made a repeating eventShow");
  await press(/^Close: “Lunch”/);
  expect(bar().textContent).toBe("");
});

it("one gone from an account already has no way back, and says what it waits for", async () => {
  await show([deletion("m", "Planning", "waiting", { copies: [{ calendarId: MINE, id: "m", state: "done" }, { calendarId: WORK_CAL.replaceAll("work", "other"), id: "m", state: "waiting" }] })]);
  open();
  expect(within(list()).getByRole("listitem").textContent).toContain("Deleted in me@example.com. Waiting for a sign-in to me@other.com");
  expect(within(list()).queryByRole("button", { name: /Restore/ })).toBeNull();
});

it.each<[string, () => void]>([
  ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
  ["the cross", () => fireEvent.click(within(list()).getByRole("button", { name: "Close" }))],
  ["a press beside it", () => fireEvent.mouseDown(list().parentElement as HTMLElement)],
])("%s closes the list, and nothing changes", async (_, close) => {
  const scope = await show([refused("d", "Dentist")]);
  open();
  fireEvent.mouseDown(list());
  expect(screen.queryByRole("dialog")).not.toBeNull();
  act(close);
  expect([screen.queryByRole("dialog"), scope.getState($deletions).length]).toEqual([null, 1]);
});

it("does not give back one Google is being asked about", async () => {
  await show([refused("d", "Dentist"), refused("l", "Lunch")], ["d"]);
  open();
  const button = (name: RegExp) => within(list()).getByRole("button", { name }) as HTMLButtonElement;
  expect([button(/^Restore: Dentist/).disabled, button(/^Restore: Lunch/).disabled]).toEqual([true, false]);
});

it("is hidden with the cross: offline stays, and no row is settled", async () => {
  const scope = await show([refused("d", "Dentist"), ended("l", "Lunch")]);
  const since = new Date(2026, 10, 11, 9, 5).getTime();
  await act(() => allSettled(connectionChanged, { scope, params: since }));
  await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Close: Not sent: 1. Google didn't allow deleting: Dentist. Not deleted: 1" })));
  expect([bar().textContent, scope.getState($deletions).map(({ id }) => id)]).toEqual([`${offlineText(since)}Retry`, ["d", "l"]]);
  await act(() => allSettled(connectionChanged, { scope, params: null }));
  expect(bar().textContent).toBe("");
});
