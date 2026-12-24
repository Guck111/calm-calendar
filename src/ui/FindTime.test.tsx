// @vitest-environment jsdom
// Guests' availability in the event form: the note next to a guest and "Find a time"
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { signInFx } from "@/model/auth";
import { $draft, draftOpened } from "@/model/editor";
import { fetchBusyFx, waitFx } from "@/model/find-time";
import { $now } from "@/model/view";
import type { EventDraft } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { formatTime, formatWeekdayDayMonth } from "@/shared/lib/date";
import type { Busy } from "@/shared/lib/find-time";
import type { Slot } from "@/shared/lib/free";
import { ME, MINE, appScope, renderIn } from "./app-scope.test-utils";
import { EventEditor } from "./EventEditor";
import { FindTime, GuestBusy, GuestsTold } from "./FindTime";

// Wednesday, November 11, 2026, 9:50
const NOW = new Date(2026, 10, 11, 9, 50);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute);
const ANNA = "anna@example.com";
const BOB = "bob@example.com";

beforeEach(() => {
  setLang("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  setLang("ru");
});

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  calendarId: MINE,
  title: "Planning",
  allDay: false,
  startDate: "2026-11-11",
  startTime: "14:00",
  endDate: "2026-11-11",
  endTime: "15:00",
  location: "",
  description: "",
  recurrence: [],
  guests: [{ email: ME, self: true }, { email: ANNA }],
  ...over,
});

type Answer = { guests: Record<string, Busy>; own: Slot[] };
type Options = { answer?: () => Promise<Answer>; opened?: EventDraft; allowed?: boolean };

const free: Answer = { guests: { [ANNA]: [] }, own: [] };

const show = async ({ answer = async () => free, opened = draft(), allowed = true }: Options = {}) => {
  const signIns: unknown[] = [];
  const scope: Scope = await appScope({
    features: { [ME]: allowed ? ["freebusy"] : [] },
    values: [[$now, NOW]],
    handlers: [
      [waitFx, async (key: string) => key],
      [fetchBusyFx, answer],
      [signInFx, async (hint: unknown) => (signIns.push(hint), ME)],
    ],
  });
  // not awaited: an answer that never comes would never settle
  await act(async () => {
    void allSettled(draftOpened, { scope, params: opened });
    await new Promise((done) => setTimeout(done, 0));
  });
  const view = renderIn(
    scope,
    <>
      <GuestBusy email={ANNA} />
      <GuestBusy email={BOB} />
      <FindTime />
    </>,
  );
  return { scope, signIns, view };
};

const find = () => screen.getByRole("button", { name: "Find a time" });
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));
const notes = (container: Element) =>
  [...container.querySelectorAll("[data-guest-busy]")].map((n) => [n.getAttribute("data-guest-busy"), n.textContent]);

describe("the note next to a guest", () => {
  it("says free, busy with the busy time, or that there is no data", async () => {
    const { view } = await show({ answer: async () => ({ guests: { [ANNA]: [{ start: at(11, 14, 30), end: at(11, 16) }], [BOB]: "unknown" }, own: [] }) });
    expect(notes(view.container)).toEqual([
      ["busy", `busy ${formatTime(at(11, 14, 30))}–${formatTime(at(11, 16))}`],
      ["unknown", "no data"],
    ]);
    expect(view.container.querySelector("[data-guest-busy=busy]")?.className).toContain("busy");
  });

  it("is free when nothing overlaps, and absent for someone Google was not asked about", async () => {
    const { view } = await show();
    expect(notes(view.container)).toEqual([["free", "free"]]);
  });

  it("stands in the form next to the guests, not next to me", async () => {
    const { scope } = await show({ answer: async () => ({ guests: { [ANNA]: [], [ME]: [] }, own: [] }) });
    cleanup();
    const view = renderIn(scope, <EventEditor />);
    expect([...view.container.querySelectorAll("li")].map((row) => [row.textContent?.includes(ANNA), notes(row)])).toEqual([
      [false, []],
      [true, [["free", "free"]]],
    ]);
  });
});

describe("told to a screen reader", () => {
  const told = () => document.querySelector("[data-find-time] [aria-live]")?.textContent;

  it("how many times are found, that it is loading, that there are none, and nothing while the list is closed", async () => {
    await show();
    expect(told()).toBe("");
    await click(find());
    expect(told()).toBe("Results: 6");
    cleanup();
    await show({ answer: () => new Promise(() => {}) });
    await click(find());
    expect(told()).toBe("Loading…");
    cleanup();
    await show({ answer: async () => ({ guests: { [ANNA]: [{ start: at(11, 0), end: at(30, 0) }] }, own: [] }) });
    await click(find());
    expect(told()).toBe("No time in the next 7 days when everyone is free");
  });

  it("an error only as an alert", async () => {
    await show({ answer: () => Promise.reject({ kind: "network", message: "offline" }) });
    await click(find());
    expect(told()).toBe("");
    expect(screen.getByRole("alert").textContent).toContain("offline");
  });

  it("the notes of all the guests", async () => {
    const { scope } = await show({ answer: async () => ({ guests: { [ANNA]: [], [BOB]: "unknown" }, own: [] }), opened: draft({ guests: [{ email: ANNA }, { email: BOB }] }) });
    cleanup();
    renderIn(scope, <GuestsTold />);
    expect(document.querySelector("[aria-live]")?.textContent).toBe(`${ANNA}: free, ${BOB}: no data`);
  });
});

describe("Find a time", () => {
  it("lists times only after the button is pressed, and hides them on a second press", async () => {
    await show();
    expect(find().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("list")).toBeNull();
    await click(find());
    expect(find().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getAllByRole("listitem")[0].textContent).toBe(
      `${formatWeekdayDayMonth(at(11, 10))}, ${formatTime(at(11, 10))}–${formatTime(at(11, 11))}`,
    );
    await click(find());
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("a click on a time sets the time of the event", async () => {
    const { scope } = await show();
    await click(find());
    await click(screen.getAllByRole("listitem")[1].querySelector("button") as HTMLElement);
    expect(scope.getState($draft)).toMatchObject({ startDate: "2026-11-11", startTime: "10:30", endDate: "2026-11-11", endTime: "11:30" });
  });

  it("names the guests whose time is unknown", async () => {
    await show({ answer: async () => ({ guests: { [ANNA]: "unknown", [BOB]: "unknown" }, own: [] }) });
    expect(screen.queryByText(/Availability unknown/)).toBeNull();
    await click(find());
    expect(screen.getByText(`Availability unknown: ${ANNA}, ${BOB}`)).toBeTruthy();
  });

  it("says when no common time is left", async () => {
    await show({ answer: async () => ({ guests: { [ANNA]: [{ start: at(11, 0), end: at(30, 0) }] }, own: [] }) });
    await click(find());
    expect(screen.getByText("No time in the next 7 days when everyone is free", { selector: "small" })).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("shows that Google has not answered yet", async () => {
    await show({ answer: () => new Promise(() => {}) });
    await click(find());
    expect(screen.getByText("Loading…", { selector: "small" })).toBeTruthy();
  });

  it("shows why the check failed", async () => {
    await show({ answer: () => Promise.reject({ kind: "network", message: "offline" }) });
    await click(find());
    expect(screen.getByText("Couldn't check availability: offline")).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("asks an account without the permission for it when pressed", async () => {
    const { signIns } = await show({ allowed: false });
    expect(find().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Give access" })).toBeNull();
    await click(find());
    expect(screen.queryByRole("button", { name: "Find a time" })).toBeNull();
    await click(screen.getByRole("button", { name: "Give access" }));
    expect(signIns).toEqual([ME]);
  });

  it("is not offered without guests", async () => {
    const { view } = await show({ opened: draft({ guests: [] }) });
    expect(view.container.innerHTML).toBe("");
  });
});
