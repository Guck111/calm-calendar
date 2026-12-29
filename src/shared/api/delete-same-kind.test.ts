// A deletion that finds something else in Google than what was deleted: an event made a series there, or a series made an event
import { beforeEach, describe, expect, it, vi } from "vitest";
import { onEventsChanged, type EventsChanged } from "./changes";
import { deleteOccurrence } from "./event-delete";
import { memoryEvents } from "./memory";
import { calendarRef } from "./ref";
import type { AppError, EventDraft, Scope } from "./types";
import { forgetMovesOfOthers } from "./write-queue";
import { t } from "@/shared/i18n";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));

type Json = Record<string, unknown>;
const [ME, WORK] = ["me@x", "work@x"];
const EVENTS = /^\/calendar\/v3\/calendars\/primary\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
const MONDAYS = "RRULE:FREQ=WEEKLY;BYDAY=MO";

/** what each account has in its calendar */
let google: Record<string, Json[]>;
/** what Google answers to a read of an event instead of what it has */
let answers: ((id?: string) => unknown) | undefined;

beforeEach(() => {
  forgetMovesOfOthers([]);
  google = { [ME]: [], [WORK]: [] };
  answers = undefined;
  googleRequest.mockReset().mockImplementation(async (account: string, method: string, path: string, query = {}, body?: Json) => {
    const [, id, more] = EVENTS.exec(path) as RegExpExecArray;
    const answer = method === "GET" ? answers?.(id) : undefined;
    if (answer !== undefined) return answer;
    const lists = { primary: google[account] };
    try {
      return memoryEvents(lists, "primary", [path, "primary", id, more] as unknown as RegExpMatchArray, () => "made", method, query, body);
    } catch (e) {
      throw { ...(e as AppError), status: Number((e as AppError).message.slice(0, 3)) };
    } finally {
      google[account] = lists.primary;
    }
  });
});

const time = (day: number, hour = 9) => ({ dateTime: new Date(Date.UTC(2026, 10, day, hour)).toISOString(), timeZone: "UTC" });
const event = (id: string, day: number, more: Json = {}): Json => ({ id, summary: "Dentist", start: time(day), end: time(day, 10), ...more });
const series = (more: Json = {}): Json => event("s", 2, { recurrence: [MONDAYS], ...more });

const chosen = (id: string, day: number, more: Partial<EventDraft> = {}): EventDraft => {
  const date = `2026-11-${String(day).padStart(2, "0")}`;
  return {
    id, calendarId: calendarRef(ME, "primary"), title: "Dentist", allDay: false, startDate: date, startTime: "09:00", endDate: date, endTime: "10:00",
    timeZone: "UTC", location: "", description: "", recurrence: [], guests: [], ...more,
  };
};
const chosenDay = (day: number): EventDraft =>
  chosen(`s_202611${String(day).padStart(2, "0")}T090000Z`, day, { recurringEventId: "s", originalStart: time(day), recurrence: [MONDAYS], originalRecurrence: [MONDAYS] });
const sent = () => googleRequest.mock.calls.map(([account, method, path]) => [account, method, path.split("/").at(-1)].join(" "));
const refused = (message: string) => ({ kind: "series_changed", message, otherKind: true });

describe("an event", () => {
  it.each([["a rule", MONDAYS], ["an added date alone", "RDATE:20261120T090000Z"]])("made a series by %s stays, with all its days, and the person is told", async (_, line) => {
    google[ME] = [event("e", 9, { recurrence: [line] })];
    const told: EventsChanged[] = [];
    const stop = onEventsChanged((change) => told.push(change));
    await expect(deleteOccurrence(chosen("e", 9), "this")).rejects.toEqual(refused(t.errors.deleteDroppedAsSeries("Dentist")));
    stop();
    expect(google[ME]).toHaveLength(1);
    expect(sent()).toEqual([`${ME} GET e`]);
    // the calendar is to be read again
    expect(told).toEqual([expect.objectContaining({ goes: [], touched: [{ calendarIds: [calendarRef(ME, "primary")] }] })]);
  });

  it("moved, renamed and given guests is still the one deleted: one read more, and they get the email", async () => {
    google[ME] = [event("e", 11, { summary: "Surgeon", attendees: [{ email: "ann@x" }] })];
    await deleteOccurrence(chosen("e", 9), "this");
    expect(google[ME]).toEqual([]);
    expect(sent()).toEqual([`${ME} GET e`, `${ME} DELETE e`]);
    expect(googleRequest.mock.lastCall?.[3]).toEqual({ sendUpdates: "all" });
  });

  it.each([
    ["whole, with the rule it got before", { ...event("e", 9), status: "cancelled", recurrence: [MONDAYS] }],
    ["by its id alone", { id: "e", status: "cancelled" }],
  ])("already deleted in Google, given %s: the deletion is done without a word", async (_, answer) => {
    answers = () => answer;
    await expect(deleteOccurrence(chosen("e", 9), "this")).resolves.toBeUndefined();
  });

  it.each([
    { kind: "network", message: "offline" },
    { kind: "google", message: "503: Backend Error", status: 503 },
    { kind: "google", message: "403: Forbidden", status: 403 },
  ])("that cannot be read is not deleted blindly: $message", async (error) => {
    google[ME] = [event("e", 9)];
    answers = () => Promise.reject(error);
    await expect(deleteOccurrence(chosen("e", 9), "this")).rejects.toEqual(error);
    expect(sent()).toEqual([`${ME} GET e`]);
  });

  it("in two accounts is asked about in each: the copy made a series stays, the event goes", async () => {
    google = { [ME]: [event("e", 9)], [WORK]: [event("copy", 9, { recurrence: [MONDAYS] })] };
    const alsoIn = [{ calendarId: calendarRef(WORK, "primary"), id: "copy", own: true as const }];
    await expect(deleteOccurrence(chosen("e", 9, { alsoIn }), "this")).rejects.toMatchObject({ kind: "series_changed", account: WORK });
    expect(google[ME]).toEqual([]);
    expect(google[WORK]).toHaveLength(1);
    expect(sent()).not.toContain(`${WORK} DELETE copy`);
  });

  it("made a series, while its copy in the other account cannot be reached: the deletion waits for the copy, and the reason comes with the next try", async () => {
    google = { [ME]: [event("e", 9, { recurrence: [MONDAYS] })], [WORK]: [event("copy", 9)] };
    const both = chosen("e", 9, { alsoIn: [{ calendarId: calendarRef(WORK, "primary"), id: "copy", own: true as const }] });
    const offline = { kind: "network", message: "offline" };
    answers = (id) => (id === "copy" ? Promise.reject(offline) : undefined);
    await expect(deleteOccurrence(both, "this")).rejects.toMatchObject({ ...offline, account: WORK });
    answers = undefined;
    await expect(deleteOccurrence(both, "this")).rejects.toMatchObject(refused(t.errors.deleteDroppedAsSeries("Dentist")));
    expect([google[ME].length, google[WORK].length]).toEqual([1, 0]);
    expect(sent()).not.toContain(`${ME} DELETE e`);
  });

  it("someone else's, with its organizer to be asked of Google, is read once", async () => {
    google = { [ME]: [event("e", 9)], [WORK]: [event("copy", 9)] };
    const alsoIn = [{ calendarId: calendarRef(WORK, "primary"), id: "copy", own: true as const }];
    await deleteOccurrence(chosen("e", 9, { alsoIn }), "this");
    expect(sent().filter((request) => request.startsWith(WORK))).toEqual([`${WORK} GET copy`, `${WORK} DELETE copy`]);
  });
});

describe("a series", () => {
  const cases = [2, 9, 16].flatMap((day) => (["this", "following"] as Scope[]).map((scope) => [day, scope] as const));

  it.each(cases)("made a single event on another day stays when the day %i was deleted (%s)", async (day, scope) => {
    google[ME] = [event("s", 20)];
    await expect(deleteOccurrence(chosenDay(day), scope)).rejects.toEqual(refused(t.errors.deleteDroppedAsSingle("Dentist")));
    expect(google[ME]).toHaveLength(1);
    expect(sent()).toEqual([`${ME} GET s`]);
  });

  it.each([
    ["whole", { ...series(), status: "cancelled" }],
    ["by its id alone", { id: "s", status: "cancelled" }],
  ])("already deleted in Google, given %s: this and following is done, and nothing is sent", async (_, answer) => {
    answers = () => answer;
    await expect(deleteOccurrence(chosenDay(16), "following")).resolves.toBeUndefined();
    expect(sent()).toEqual([`${ME} GET s`]);
  });

  it("cut before the day that waits to be deleted, then deleted whole in Google: that day goes as of a series that is gone, without a reason to delete it again", async () => {
    google[ME] = [event("s_20261116T090000Z", 16)];
    answers = (id) => (id === "s" ? { ...series({ recurrence: [`${MONDAYS};UNTIL=20261108T225959Z`] }), status: "cancelled" } : undefined);
    await expect(deleteOccurrence(chosenDay(16), "this")).resolves.toBeUndefined();
    expect(google[ME]).toEqual([]);
  });

  it("still one is deleted as before", async () => {
    google[ME] = [series()];
    await deleteOccurrence(chosenDay(16), "following");
    await deleteOccurrence(chosenDay(2), "following");
    expect(sent()).toEqual([`${ME} GET s`, `${ME} PATCH s`, `${ME} GET s`, `${ME} DELETE s`]);
    expect(google[ME]).toEqual([]);
  });
});
