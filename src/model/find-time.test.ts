// Guests' availability in the event form: who is busy at the time of the event, and when everyone is free
import { allSettled, fork, type Scope } from "effector";
import { describe, expect, it } from "vitest";
import type { Account, EventDraft } from "../shared/api/types";
import type { Busy } from "../shared/lib/find-time";
import type { Slot } from "../shared/lib/free";
import { localTimeZone } from "../shared/lib/date";
import { fetchStatusFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import { $draft, draftChanged, draftOpened, editorClosed } from "./editor";
import {
  $canFindTime,
  $findTimeAllowed,
  $findTimeError,
  $guestStates,
  $suggestions,
  $unknownGuests,
  fetchBusyFx,
  slotPicked,
  waitFx,
} from "./find-time";
import { $now } from "./view";

const ME = "me@example.com";
const WORK = "work@example.com";
const me: Account = { email: ME, signedIn: true, features: ["freebusy"] };
const work: Account = { email: WORK, signedIn: true, features: ["freebusy"] };

// the tests build times on the clock of the computer they run on
const ZONE = localTimeZone();

// Wednesday 11 November 2026, 9:50
const NOW = new Date(2026, 10, 11, 9, 50);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute);
const slot = (day: number, from: number, to: number): Slot => ({ start: at(day, from), end: at(day, to) });

const draft = (over: Partial<EventDraft> = {}): EventDraft => ({
  calendarId: `${ME}\u0000primary`,
  title: "Planning",
  allDay: false,
  startDate: "2026-11-11",
  startTime: "14:00",
  endDate: "2026-11-11",
  endTime: "15:00",
  location: "",
  description: "",
  recurrence: [],
  guests: [{ email: ME, self: true }, { email: "anna@example.com" }],
  ...over,
});

type Asked = { account: string; guests: string[]; own: string[]; range: { start: Date; end: Date } };
type Answer = { guests: Record<string, Busy>; own: Slot[] };

const form = async (
  opened: EventDraft,
  answer: Answer | ((asked: Asked) => Promise<Answer>) = { guests: { "anna@example.com": [] }, own: [] },
  accounts: Account[] = [me, work],
): Promise<{ scope: Scope; asked: Asked[] }> => {
  const asked: Asked[] = [];
  const scope = fork({
    values: [[$now, NOW]],
    handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })],
      // the calendar itself is not part of these tests
      [fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
      [waitFx, async (key: string) => key],
      [fetchBusyFx, async (request: Asked) => (asked.push(request), typeof answer === "function" ? answer(request) : answer)],
    ] as Parameters<typeof fork>[0] extends { handlers?: infer H } | undefined ? H : never,
  });
  await allSettled(fetchStatusFx, { scope });
  await allSettled(draftOpened, { scope, params: opened });
  return { scope, asked };
};

describe("asking Google", () => {
  it("happens for a timed event with guests: the guests as the event's account, my own time from each of my accounts", async () => {
    const { scope, asked } = await form(draft());
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ account: ME, guests: ["anna@example.com"], own: [ME, WORK] });
    // the day of the event and a week of days to look for another time
    expect(asked[0].range).toEqual({ start: at(11, 0), end: at(19, 0) });
    expect(scope.getState($canFindTime)).toBe(true);
    expect(scope.getState($findTimeAllowed)).toBe(true);
  });

  it("is not needed without guests, for an all-day event, or for someone else's meeting", async () => {
    for (const d of [draft({ guests: [] }), draft({ guests: [{ email: ME, self: true }] }), draft({ allDay: true }), draft({ guests: undefined })]) {
      const { scope, asked } = await form(d);
      expect(asked).toEqual([]);
      expect(scope.getState($canFindTime)).toBe(false);
    }
  });

  it("is not done for an account that has not allowed it: the form offers to give access", async () => {
    const { scope, asked } = await form(draft(), undefined, [{ ...me, features: [] }, work]);
    expect(asked).toEqual([]);
    expect(scope.getState($canFindTime)).toBe(true);
    expect(scope.getState($findTimeAllowed)).toBe(false);
  });

  it("my accounts that have not allowed it are left out of my own time", async () => {
    const { asked } = await form(draft(), undefined, [me, { ...work, features: ["tasks"] }]);
    expect(asked[0].own).toEqual([ME]);
  });

  it("is repeated when the guests or the day change, not when the hour or the title does", async () => {
    const { scope, asked } = await form(draft());
    await allSettled(draftChanged, { scope, params: { title: "Planning, part two" } });
    await allSettled(draftChanged, { scope, params: { startTime: "16:00" } });
    expect(asked).toHaveLength(1);
    await allSettled(draftChanged, { scope, params: { guests: [...(draft().guests ?? []), { email: "ivan@example.com" }] } });
    expect(asked).toHaveLength(2);
    expect(asked[1].guests).toEqual(["anna@example.com", "ivan@example.com"]);
    await allSettled(draftChanged, { scope, params: { startDate: "2026-11-12" } });
    expect(asked).toHaveLength(3);
    expect(asked[2].range.start).toEqual(at(12, 0));
  });

  it("an answer that arrives after the guests changed is dropped", async () => {
    const answers: ((a: Answer) => void)[] = [];
    const { scope } = await form(draft({ guests: [{ email: ME, self: true }] }), () => new Promise<Answer>((ok) => answers.push(ok)));
    const first = allSettled(draftChanged, { scope, params: { guests: [{ email: ME, self: true }, { email: "anna@example.com" }] } });
    // the first question is already on its way to Google when the guests change again
    await new Promise((r) => setTimeout(r, 0));
    const second = allSettled(draftChanged, { scope, params: { guests: [{ email: ME, self: true }, { email: "ivan@example.com" }] } });
    await new Promise((r) => setTimeout(r, 0));
    answers[1]({ guests: { "ivan@example.com": [] }, own: [] });
    answers[0]({ guests: { "anna@example.com": [slot(11, 14, 15)] }, own: [] });
    await Promise.all([first, second]);
    expect(Object.keys(scope.getState($guestStates))).toEqual(["ivan@example.com"]);
  });

  it("a failure is shown, and closing the form forgets everything", async () => {
    const { scope } = await form(draft(), () => Promise.reject({ kind: "google", message: "Google returned error 500" }));
    expect(scope.getState($findTimeError)).toContain("Google returned error 500");
    await allSettled(editorClosed, { scope });
    expect(scope.getState($findTimeError)).toBeNull();
    expect(scope.getState($guestStates)).toEqual({});
  });
});

describe("each guest at the time of the event", () => {
  const answer: Answer = {
    guests: { "anna@example.com": [slot(11, 14, 15)], "ivan@example.com": [], "bob@other.org": "unknown" },
    own: [],
  };
  const guests = [{ email: ME, self: true }, { email: "anna@example.com" }, { email: "ivan@example.com" }, { email: "bob@other.org" }];

  it("is busy, free or unknown, and follows the time in the form without asking again", async () => {
    const { scope, asked } = await form(draft({ guests }), answer);
    expect(scope.getState($guestStates)).toEqual({
      "anna@example.com": { kind: "busy", slot: slot(11, 14, 15) },
      "ivan@example.com": { kind: "free" },
      "bob@other.org": { kind: "unknown" },
    });
    expect(scope.getState($unknownGuests)).toEqual(["bob@other.org"]);
    await allSettled(draftChanged, { scope, params: { startTime: "15:00" } });
    expect(scope.getState($guestStates)["anna@example.com"]).toEqual({ kind: "free" });
    expect(asked).toHaveLength(1);
  });

  it("a meeting already in the guests' calendars does not make them busy with itself", async () => {
    const existing = draft({ id: "e1", guests, originalTimes: { zone: ZONE, start: at(11, 14), end: at(11, 15) }, timeZone: ZONE });
    const { scope } = await form(existing, answer);
    expect(scope.getState($guestStates)["anna@example.com"]).toEqual({ kind: "free" });
  });
});

describe("times when everyone is free", () => {
  it("skip my own busy time and every guest's, and ignore guests Google does not tell about", async () => {
    const { scope } = await form(draft({ guests: [{ email: ME, self: true }, { email: "anna@example.com" }, { email: "bob@other.org" }] }), {
      guests: { "anna@example.com": [slot(11, 10, 12)], "bob@other.org": "unknown" },
      own: [slot(11, 12, 16)],
    });
    const found = scope.getState($suggestions);
    expect(found[0]).toEqual({ start: at(11, 16), end: at(11, 17) });
    expect(found.length).toBeLessThanOrEqual(6);
  });

  it("keep the length of the event", async () => {
    const { scope } = await form(draft({ endTime: "15:30" }));
    const [first] = scope.getState($suggestions);
    expect(first).toEqual({ start: at(11, 10), end: at(11, 11, 30) });
  });

  it("the old time of the event being edited is free again", async () => {
    const existing = draft({ id: "e1", startTime: "10:00", endTime: "11:00", timeZone: ZONE, originalTimes: { zone: ZONE, start: at(11, 10), end: at(11, 11) } });
    const { scope } = await form(existing, { guests: { "anna@example.com": [slot(11, 10, 11)] }, own: [slot(11, 10, 11)] });
    expect(scope.getState($suggestions)[0]).toEqual({ start: at(11, 10), end: at(11, 11) });
  });

  it("a picked time goes into the form, in the time zone of the event", async () => {
    const { scope } = await form(draft({ endTime: "15:30", timeZone: ZONE }));
    await allSettled(slotPicked, { scope, params: { start: at(12, 9, 30), end: at(12, 11) } });
    expect(scope.getState($draft)).toMatchObject({ startDate: "2026-11-12", startTime: "09:30", endDate: "2026-11-12", endTime: "11:00" });
  });
});
