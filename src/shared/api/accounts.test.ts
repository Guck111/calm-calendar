import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Calendar, EventDraft } from "./types";

const googleRequest = vi.fn();
vi.mock("./bridge", async (original) => ({
  ...(await original<typeof import("./bridge")>()),
  googleRequest: (...args: unknown[]) => googleRequest(...args),
  isAppError: (e: unknown) => typeof e === "object" && e !== null && "kind" in e,
}));

const { calendarRef, splitRef } = await import("./ref");
const { calendarVisible, listAllCalendars } = await import("./calendar");
const { saveEvent } = await import("./event-save");
const { forgetMovesOfOthers } = await import("./write-queue");
const { toCalendarEvent } = await import("./google-events");

beforeEach(() => {
  googleRequest.mockReset();
  forgetMovesOfOthers([]);
});

const ME = "me@gmail.com";
const WORK = "work@company.com";

const draft = (over: Partial<EventDraft>): EventDraft => ({
  calendarId: calendarRef(ME, "primary"),
  title: "Встреча",
  allDay: false,
  startDate: "2026-11-04",
  startTime: "09:00",
  endDate: "2026-11-04",
  endTime: "10:00",
  location: "",
  description: "",
  recurrence: [],
  ...over,
});

describe("multiple accounts", () => {
  it("the same Google calendar in two accounts — different app calendars", () => {
    const holidays = "ru.russian#holiday@group.v.calendar.google.com";
    expect(calendarRef(ME, holidays)).not.toBe(calendarRef(WORK, holidays));
    expect(splitRef(calendarRef(WORK, holidays))).toEqual({ account: WORK, googleId: holidays });
  });

  it("an event knows its account, the key tells accounts apart", () => {
    const raw = { id: "e1", start: { dateTime: "2026-11-04T09:00:00Z" }, iCalUID: "x@google.com" };
    const mine = toCalendarEvent(calendarRef(ME, "primary"), raw);
    const work = toCalendarEvent(calendarRef(WORK, "primary"), raw);
    expect(mine).toMatchObject({ account: ME, iCalUID: "x@google.com", free: false });
    expect(mine?.key).not.toBe(work?.key);
  });

  it("the request goes from the calendar's account and with the calendar id in Google", async () => {
    googleRequest.mockResolvedValue({});
    await saveEvent(draft({ calendarId: calendarRef(WORK, "team@company.com") }));
    expect(googleRequest).toHaveBeenCalledWith(
      WORK,
      "POST",
      "/calendar/v3/calendars/team%40company.com/events",
      undefined,
      expect.objectContaining({ summary: "Встреча" }),
    );
  });

  it("moving between calendars of one account — via move, between accounts — an error without requests", async () => {
    googleRequest.mockResolvedValue({});
    await saveEvent(draft({ id: "e1", originalCalendarId: calendarRef(ME, "primary"), calendarId: calendarRef(ME, "sport") }));
    expect(googleRequest.mock.calls[0]).toEqual([ME, "POST", "/calendar/v3/calendars/primary/events/e1/move", { destination: "sport" }, undefined]);

    googleRequest.mockClear();
    await expect(
      saveEvent(draft({ id: "e2", originalCalendarId: calendarRef(ME, "primary"), calendarId: calendarRef(WORK, "primary") })),
    ).rejects.toMatchObject({ kind: "other" });
    expect(googleRequest).not.toHaveBeenCalled();
  });

  it("if one account didn't respond, the other accounts' calendars still arrive", async () => {
    googleRequest.mockImplementation((account: string) =>
      account === WORK
        ? Promise.reject({ kind: "not_signed_in", message: "" })
        : Promise.resolve({ items: [{ id: "primary", summary: "Личное", accessRole: "owner", primary: true }] }),
    );
    const result = await listAllCalendars([ME, WORK]);
    expect(result.calendars.map((c) => [c.account, c.googleId])).toEqual([[ME, "primary"]]);
    expect(result).toMatchObject({ failed: [WORK], lost: [WORK] });
  });

  it("calendar enabled state from the single-account version is kept", () => {
    const c = { id: calendarRef(ME, "sport"), googleId: "sport", selected: true } as Calendar;
    expect(calendarVisible(c, { sport: false })).toBe(false);
    expect(calendarVisible(c, { sport: false, [c.id]: true })).toBe(true);
  });
});
