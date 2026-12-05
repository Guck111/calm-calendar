// Event search: what the list under the input shows
import { allSettled, fork } from "effector";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Calendar, CalendarEvent } from "../shared/api/types";
import { $results, $searchProblem, queryChanged, searchFx, searchRequested } from "./search";
import { t } from "../shared/i18n";
import { searchEvents } from "../shared/api/calendar";

vi.mock("../shared/api/calendar", async (original) => ({
  ...(await original<typeof import("../shared/api/calendar")>()),
  searchEvents: vi.fn(),
}));

const dentist = { key: "d", id: "d", calendarId: "c", title: "Dentist" } as unknown as CalendarEvent;

describe("search results", () => {
  it("results of the previous text are not shown under the new one", async () => {
    const scope = fork({ handlers: [[searchFx, async ({ id }: { id: number }) => ({ id, results: [dentist], failed: [] })]] });
    await allSettled(queryChanged, { scope, params: "dentist" });
    await allSettled(searchRequested, { scope });
    expect(scope.getState($results)).toEqual([dentist]);

    // the next search waits for a pause in typing; until then Enter must have nothing to open
    await allSettled(queryChanged, { scope, params: "lunch" });
    expect(scope.getState($results)).toBeNull();
  });

  it("a late answer for the previous text is not shown either", async () => {
    let answer!: () => void;
    const scope = fork({
      handlers: [[searchFx, ({ id }: { id: number }) => new Promise((ok) => (answer = () => ok({ id, results: [dentist], failed: [] })))]],
    });
    await allSettled(queryChanged, { scope, params: "dentist" });
    // allSettled waits for the open search too, so the new text is typed without waiting
    const steps = [allSettled(searchRequested, { scope }), allSettled(queryChanged, { scope, params: "lunch" })];
    answer();
    await Promise.all(steps);
    expect(scope.getState($results)).toBeNull();
  });
});

describe("search when Google doesn't answer", () => {
  it("a failed search says so instead of 'nothing found'", async () => {
    const scope = fork({ handlers: [[searchFx, () => Promise.reject({ kind: "network", message: "offline" })]] });
    await allSettled(queryChanged, { scope, params: "dentist" });
    await allSettled(searchRequested, { scope });
    expect(scope.getState($results)).toEqual([]);
    expect(scope.getState($searchProblem)).toBe(t.search.failed("offline"));
  });

  it("results from part of the calendars name the ones that didn't answer", async () => {
    const scope = fork({
      handlers: [[searchFx, async ({ id }: { id: number }) => ({ id, results: [dentist], failed: ["Work"], cut: false })]],
    });
    await allSettled(queryChanged, { scope, params: "dentist" });
    await allSettled(searchRequested, { scope });
    expect(scope.getState($results)).toEqual([dentist]);
    expect(scope.getState($searchProblem)).toBe(t.search.partial("Work"));
  });

  it("results cut short by too many matches say so above the ones shown", async () => {
    const scope = fork({
      handlers: [[searchFx, async ({ id }: { id: number }) => ({ id, results: [dentist], failed: [], cut: true })]],
    });
    await allSettled(queryChanged, { scope, params: "dentist" });
    await allSettled(searchRequested, { scope });
    expect(scope.getState($results)).toEqual([dentist]);
    expect(scope.getState($searchProblem)).toBe(t.search.cut);
  });

  it("results cut short by too many matches say so, also with nothing left to show", async () => {
    const scope = fork({
      handlers: [[searchFx, async ({ id }: { id: number }) => ({ id, results: [], failed: ["Work"], cut: true })]],
    });
    await allSettled(queryChanged, { scope, params: "dentist" });
    await allSettled(searchRequested, { scope });
    expect(scope.getState($results)).toEqual([]);
    expect(scope.getState($searchProblem)).toBe(`${t.search.partial("Work")} · ${t.search.cut}`);
  });
});

describe("a meeting several accounts were invited to", () => {
  const calendar = (account: string) => ({ id: `${account}|primary`, account, name: account, accessRole: "owner" }) as Calendar;
  const copy = (account: string, more: Partial<CalendarEvent> = {}) =>
    ({
      key: `${account}|m`,
      id: `m-${account}`,
      calendarId: `${account}|primary`,
      account,
      iCalUID: "meeting",
      title: "Planning",
      start: new Date(2030, 0, 7, 10),
      end: new Date(2030, 0, 7, 11),
      ...more,
    }) as CalendarEvent;
  const search = async () => {
    const found = await allSettled(searchFx, {
      scope: fork(),
      params: { query: "planning", calendars: [calendar("me@x"), calendar("work@x")], id: 1 },
    });
    return found.value as { results: CalendarEvent[]; cut: boolean };
  };

  beforeEach(() => {
    vi.mocked(searchEvents).mockReset();
  });

  it("is found once, with the Do not disturb mark of the other copy and the copy to change it in", async () => {
    vi.mocked(searchEvents).mockImplementation(async (calendarId) =>
      ({ events: calendarId.startsWith("me@x") ? [copy("me@x")] : [copy("work@x", { remindInQuiet: true })] }),
    );
    const { results: [meeting, ...rest], cut } = await search();
    expect(cut).toBe(false);
    expect(rest).toEqual([]);
    expect(meeting).toMatchObject({ calendarId: "me@x|primary", remindInQuiet: true, alsoIn: [{ calendarId: "work@x|primary", id: "m-work@x" }] });
  });

  it("found in an account that organizes it, opens with that copy to delete too and its guests to tell", async () => {
    const owned = (account: string) => ({ ...calendar(account), owned: true as const });
    const guests = [{ email: "work@x", self: true }, { email: "kate@x" }];
    vi.mocked(searchEvents).mockImplementation(async (calendarId) =>
      ({ events: calendarId.startsWith("me@x") ? [copy("me@x")] : [copy("work@x", { attendees: guests, organizerSelf: true } as Partial<CalendarEvent>)] }),
    );
    const found = await allSettled(searchFx, {
      scope: fork(),
      params: { query: "planning", calendars: [owned("me@x"), owned("work@x")], id: 1 },
    });
    const [meeting] = (found.value as { results: CalendarEvent[] }).results;
    expect(meeting.alsoIn).toEqual([expect.objectContaining({ calendarId: "work@x|primary", own: true, notifiesGuests: true })]);
  });

  it("keeps the copies of one meeting together within the 40 results", async () => {
    const earlier = Array.from({ length: 39 }, (_, i) =>
      copy("me@x", { key: `e${i}`, id: `e${i}`, iCalUID: `e${i}`, start: new Date(2030, 0, 6, 0, i), end: new Date(2030, 0, 6, 1, i) }),
    );
    vi.mocked(searchEvents).mockImplementation(async (calendarId) =>
      ({ events: calendarId.startsWith("me@x") ? [...earlier, copy("me@x")] : [copy("work@x", { remindInQuiet: true })] }),
    );
    const { results } = await search();
    expect(results).toHaveLength(40);
    expect(results[39]).toMatchObject({ calendarId: "me@x|primary", remindInQuiet: true, alsoIn: [{ calendarId: "work@x|primary" }] });
  });

  it("shows nothing after the last match of a calendar whose matches Google cut short, so no meeting comes without its copy", async () => {
    const on = (account: string, day: number) =>
      copy(account, { key: `${account}|${day}`, id: `m${day}-${account}`, start: new Date(2030, 0, day, 10), end: new Date(2030, 0, day, 11) });
    vi.mocked(searchEvents).mockImplementation(async (calendarId) =>
      calendarId.startsWith("me@x")
        ? { events: [on("me@x", 7), on("me@x", 8)], completeBefore: new Date(2030, 0, 8, 10) }
        : { events: [on("work@x", 7), on("work@x", 8), on("work@x", 9)] },
    );
    const { results, cut } = await search();
    expect(results.map((e) => [e.key, e.alsoIn?.map((c) => c.id)])).toEqual([["me@x|7", ["m7-work@x"]]]);
    expect(cut).toBe(true);
  });
});
