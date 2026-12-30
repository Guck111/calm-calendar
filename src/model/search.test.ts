// Event search: what the list under the input shows
import { allSettled, fork, scopeBind, type EventCallable } from "effector";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AppError, Calendar, CalendarEvent } from "@/shared/api/types";
import { fetchStatusFx, signOutFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import { hiddenFor } from "./editor";
import { fromEvent } from "./event-draft";
import { eventsChanged, eventsHidden, fetchEventsFx } from "./events";
import { $results, $searchProblem, queryChanged, searchClosed, searchFx, searchRequested } from "./search";
import { t } from "@/shared/i18n";
import { searchEvents } from "@/shared/api/calendar";

vi.mock("@/shared/api/calendar", async (original) => ({
  ...(await original<typeof import("@/shared/api/calendar")>()),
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

describe("search while Google asked the app to wait", () => {
  const PAUSED: AppError = { kind: "paused", message: "Too many requests", retryIn: 60_000 };
  const found = { ...dentist, start: new Date(2026, 10, 11, 16), end: new Date(2026, 10, 11, 17) };
  const calendars = ["home", "work"].map((id) => ({ id, account: "me@x", name: id, accessRole: "owner", selected: true }) as Calendar);
  const searched = async (refusals: Record<string, AppError>) => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const search = vi.mocked(searchEvents).mockReset();
    search.mockImplementation(async (id) => (refusals[id] ? Promise.reject(refusals[id]) : { events: id === "home" ? [found] : [] }));
    const scope = fork({ handlers: [
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: [{ email: "me@x", signedIn: true, features: [] }] })],
      [fetchCalendarsFx, async () => ({ calendars, failed: [], lost: [] })],
      [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
    ] });
    await allSettled(fetchStatusFx, { scope });
    const [type, start, close] = [queryChanged, searchRequested, searchClosed].map((unit) => scopeBind(unit as EventCallable<string | void>, { scope }));
    type(" dentist ");
    start();
    await vi.advanceTimersByTimeAsync(59_999);
    return { search, scope, type, start, close, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  };

  it.each([
    ["no calendar was searched", { home: PAUSED, work: PAUSED }, [], t.search.failed(PAUSED.message)],
    ["one was not searched, and only that one is asked", { work: PAUSED } as Record<string, AppError>, [found], t.search.partial("work")],
  ])("says so and goes again by itself after the wait: %s", async (_, refusals: Record<string, AppError>, atFirst, problem) => {
    const { search, scope, wait } = await searched(refusals);
    expect(search).toHaveBeenCalledTimes(2);
    expect(scope.getState($results)).toEqual(atFirst);
    expect(scope.getState($searchProblem)).toBe(problem);
    const refusedOnes = Object.keys(refusals);
    for (const id of refusedOnes) delete refusals[id];
    await wait(1);
    expect(search.mock.calls.slice(2).map(([id, query]) => [id, query])).toEqual(refusedOnes.map((id) => [id, "dentist"]));
    expect(scope.getState($results)).toEqual([found]);
    expect(scope.getState($searchProblem)).toBeNull();
    await wait(600_000);
    expect(search).toHaveBeenCalledTimes(2 + refusedOnes.length);
  });

  it("refused twice in a row still keeps what the others gave, and asks all of them for another text", async () => {
    const { search, scope, type, start, wait } = await searched({ work: PAUSED });
    await wait(1);
    expect(search.mock.calls.slice(2).map(([id]) => id)).toEqual(["work"]);
    expect(scope.getState($results)).toEqual([found]);
    await wait(60_000);
    expect(search.mock.calls.slice(3).map(([id]) => id)).toEqual(["work"]);
    type("lunch");
    start();
    await wait(1);
    expect(search.mock.calls.slice(4).map(([id, query]) => [id, query])).toEqual([["home", "lunch"], ["work", "lunch"]]);
  });

  it("does not go again for a text that is no longer there, nor twice for one searched again meanwhile", async () => {
    const errors = vi.spyOn(console, "error");
    for (const change of ["type", "close"] as const) {
      const search = await searched({ home: PAUSED, work: PAUSED });
      search[change]("lunch");
      await search.wait(600);
      expect(search.search).toHaveBeenCalledTimes(2);
    }
    expect(errors).not.toHaveBeenCalled();
    const { search, start, wait } = await searched({ home: PAUSED, work: PAUSED });
    start();
    await wait(1_000);
    expect(search).toHaveBeenCalledTimes(4);
  });

  it("on its way when an account signs out shows nothing of it under the same text typed again", async () => {
    const answers: (() => void)[] = [];
    const scope = fork({ handlers: [
      [searchFx, ({ id }: { id: number }) => new Promise((done) => answers.push(() => done({ id, results: [dentist], failed: [], cut: false })))],
      [signOutFx, async () => {}],
    ] as never });
    const [type, start, out] = [queryChanged, searchRequested, signOutFx].map((unit) => scopeBind(unit as EventCallable<string | void>, { scope }));
    for (const text of ["dentist", "lunch"]) {
      type(text);
      start();
    }
    out();
    await vi.waitFor(() => expect(scope.getState(signOutFx.pending)).toBe(false));
    for (const [i, text] of ["dentist", "lunch"].entries()) {
      type(text);
      answers[i]();
      await new Promise((done) => setTimeout(done, 0));
      expect(scope.getState($results)).toBeNull();
    }
  });

  it("does not go again by itself after another failure", async () => {
    const { search, wait } = await searched({ home: PAUSED, work: { kind: "network", message: "offline" } });
    await wait(600_000);
    expect(search).toHaveBeenCalledTimes(2);
  });
});

/** what the list shows after a real search through these calendars */
const shownFrom = async (calendars: Calendar[]) => {
  const accounts = [...new Set(calendars.map((c) => c.account))].map((email) => ({ email, signedIn: true, features: [] }));
  const scope = fork({ handlers: [
    [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts })],
    [fetchCalendarsFx, async () => ({ calendars, failed: [], lost: [] })],
    [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
  ] });
  await allSettled(fetchStatusFx, { scope });
  await allSettled(queryChanged, { scope, params: "planning" });
  await allSettled(searchRequested, { scope });
  return { scope, shown: () => scope.getState($results) as CalendarEvent[] };
};

describe("more matches than the list shows", () => {
  const home = { id: "home", account: "me@x", name: "home", accessRole: "owner", selected: true } as Calendar;
  const day = (i: number, more: Partial<CalendarEvent> = {}) =>
    ({ key: `${i}`, id: `${i}`, calendarId: "home", account: "me@x", title: "Planning", start: new Date(2030, 0, i, 10), end: new Date(2030, 0, i, 11), ...more }) as CalendarEvent;
  const series = Array.from({ length: 60 }, (_, i) => day(i + 1, { recurring: true, recurringEventId: "s", originalStart: { dateTime: new Date(2030, 0, i + 1, 10).toISOString() } }));

  it("gives the 40 best results", async () => {
    vi.mocked(searchEvents).mockReset().mockResolvedValue({ events: series });
    const { shown } = await shownFrom([home]);
    expect(shown().map((e) => e.id)).toEqual(series.slice(0, 40).map((e) => e.id));
  });

  it("the days of a series just deleted take no room from the other matches", async () => {
    vi.mocked(searchEvents).mockReset().mockResolvedValue({ events: [...series, day(300)] });
    const { scope, shown } = await shownFrom([home]);
    await allSettled(eventsHidden, { scope, params: [hiddenFor({ draft: fromEvent(series[1]), scope: "following" })] });
    expect(shown().map((e) => e.id)).toEqual(["1", "300"]);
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

  it("found in two accounts, opens the copy of the one that organizes it, with the other to delete too", async () => {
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
    expect(meeting.alsoIn).toEqual([expect.objectContaining({ calendarId: "me@x|primary", own: true })]);
    expect(meeting).toMatchObject({ calendarId: "work@x|primary", attendees: guests });
  });

  describe("deleted in Google while the list is open", () => {
    const mine = { ...calendar("me@x"), id: "me@x\u0000me@x", owned: true as const, selected: true };
    const goes = (...events: CalendarEvent[]) => ({ goes: events.map(({ calendarId, id }) => ({ calendarId, id, at: { run: "r", n: 1, wall: 1 } })), comes: [], touched: [] });

    it.each([
      ["of someone else, seen through another account", "ann@x", { accessRole: "reader" }],
      ["of one's own second account, which Google did not let go", "work@x", { owned: true as const }],
    ])("gives way to the living copy %s", async (_, whose, more) => {
      const theirs = { ...calendar("work@x"), id: `work@x\u0000${whose}`, selected: true, ...more } as Calendar;
      const [own, other] = [mine, theirs].map(({ id, account }) => copy(account, { calendarId: id, key: id }));
      vi.mocked(searchEvents).mockImplementation(async (id) => ({ events: [id === mine.id ? own : other] }));
      const { scope, shown } = await shownFrom([mine, theirs]);
      expect(shown().map((e) => e.calendarId)).toEqual([mine.id]);
      await allSettled(eventsChanged, { scope, params: goes(own) });
      expect(shown().map((e) => e.calendarId)).toEqual([theirs.id]);
      await allSettled(eventsChanged, { scope, params: goes(other) });
      expect(shown()).toEqual([]);
    });

    it("leaves what the other calendars gave while one of them did not answer", async () => {
      const silent = calendar("work@x");
      const [first, second] = ["first", "second"].map((id) => copy("me@x", { calendarId: mine.id, key: id, id, iCalUID: id }));
      vi.mocked(searchEvents).mockImplementation(async (id) => {
        if (id === mine.id) return { events: [first, second] };
        throw { kind: "network", message: "offline" };
      });
      const { scope, shown } = await shownFrom([mine, silent]);
      expect(shown()).toEqual([first, second]);
      await allSettled(eventsChanged, { scope, params: goes(first) });
      expect(shown()).toEqual([second]);
    });

    it("leaves the others in their order, up to 40, and none from after the end of an answer Google cut short", async () => {
      const at = (id: string, start: Date) => copy("me@x", { calendarId: mine.id, key: id, id, iCalUID: id, start, end: new Date(+start + 60_000) });
      const coming = Array.from({ length: 60 }, (_, minute) => at(`m${minute}`, new Date(2030, 0, 6, 0, minute)));
      const past = at("past", new Date(2020, 0, 1));
      vi.mocked(searchEvents).mockResolvedValue({ events: [past, ...coming], completeBefore: new Date(2030, 0, 6, 0, 45) });
      const { scope, shown } = await shownFrom([mine]);
      expect(shown()).toEqual(coming.slice(0, 40));
      await allSettled(eventsChanged, { scope, params: goes(...coming.slice(3, 10)) });
      expect(shown()).toEqual([...coming.slice(0, 3), ...coming.slice(10, 45), past]);
    });
  });

  it("keeps the copies of one meeting together within the 40 results", async () => {
    const earlier = Array.from({ length: 39 }, (_, i) =>
      copy("me@x", { key: `e${i}`, id: `e${i}`, iCalUID: `e${i}`, start: new Date(2030, 0, 6, 0, i), end: new Date(2030, 0, 6, 1, i) }),
    );
    vi.mocked(searchEvents).mockImplementation(async (calendarId) =>
      ({ events: calendarId.startsWith("me@x") ? [...earlier, copy("me@x")] : [copy("work@x", { remindInQuiet: true })] }),
    );
    const { shown } = await shownFrom(["me@x", "work@x"].map((account) => ({ ...calendar(account), selected: true })));
    expect(shown()).toHaveLength(40);
    expect(shown()[39]).toMatchObject({ calendarId: "me@x|primary", remindInQuiet: true, alsoIn: [{ calendarId: "work@x|primary" }] });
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
