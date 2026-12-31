// Event search: what the list under the input shows
import { allSettled, fork, scopeBind, type EventCallable } from "effector";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AppError, Calendar, CalendarEvent } from "@/shared/api/types";
import { fetchStatusFx, signOutFx } from "./auth";
import { fetchCalendarsFx } from "./calendars";
import { deletionChosen } from "./deletions";
import { deletionFor } from "./deletions.test-utils";
import { eventsChanged, fetchEventsFx } from "./events";
import { $results, $searchProblem, queryChanged, searchClosed, searchFx, searchRequested } from "./search";
import { t } from "@/shared/i18n";
import { asRead, googleToRead } from "@/shared/api/google.test-utils";
import { calendarRef } from "@/shared/api/ref";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("@/shared/api/bridge", async (original) => ({ ...(await original<typeof import("@/shared/api/bridge")>()), googleRequest }));
const { searchEvents, search: google, request } = googleToRead();
beforeEach(() => {
  searchEvents.mockReset();
  google.page = Infinity;
  googleRequest.mockReset().mockImplementation(request);
});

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
  const [HOME, WORK] = ["home", "work"].map((id) => calendarRef("me@x", id));
  const found = asRead({ ...dentist, calendarId: HOME, start: new Date(2026, 10, 11, 16), end: new Date(2026, 10, 11, 17) });
  const calendars = [HOME, WORK].map((id) => ({ id, account: "me@x", name: id === HOME ? "home" : "work", accessRole: "owner", selected: true }) as Calendar);
  const searched = async (refusals: Record<string, AppError>) => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const search = searchEvents.mockReset();
    search.mockImplementation(async (id) => {
      if (refusals[id]) throw refusals[id];
      return id === HOME ? [found] : [];
    });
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
    ["no calendar was searched", { [HOME]: PAUSED, [WORK]: PAUSED }, [], t.search.failed(PAUSED.message)],
    ["one was not searched, and only that one is asked", { [WORK]: PAUSED } as Record<string, AppError>, [found], t.search.partial("work")],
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
    const { search, scope, type, start, wait } = await searched({ [WORK]: PAUSED });
    await wait(1);
    expect(search.mock.calls.slice(2).map(([id]) => id)).toEqual([WORK]);
    expect(scope.getState($results)).toEqual([found]);
    await wait(60_000);
    expect(search.mock.calls.slice(3).map(([id]) => id)).toEqual([WORK]);
    type("lunch");
    start();
    await wait(1);
    expect(search.mock.calls.slice(4).map(([id, query]) => [id, query])).toEqual([[HOME, "lunch"], [WORK, "lunch"]]);
  });

  it("does not go again for a text that is no longer there, nor twice for one searched again meanwhile", async () => {
    const errors = vi.spyOn(console, "error");
    for (const change of ["type", "close"] as const) {
      const search = await searched({ [HOME]: PAUSED, [WORK]: PAUSED });
      search[change]("lunch");
      await search.wait(600);
      expect(search.search).toHaveBeenCalledTimes(2);
    }
    expect(errors).not.toHaveBeenCalled();
    const { search, start, wait } = await searched({ [HOME]: PAUSED, [WORK]: PAUSED });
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
    const { search, wait } = await searched({ [HOME]: PAUSED, [WORK]: { kind: "network", message: "offline" } });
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
  const home = { id: calendarRef("me@x", "home"), account: "me@x", name: "home", accessRole: "owner", selected: true } as Calendar;
  const day = (i: number, more: Partial<CalendarEvent> = {}) =>
    asRead({ id: `${i}`, calendarId: home.id, title: "Planning", start: new Date(2030, 0, i, 10), end: new Date(2030, 0, i, 11), ...more } as CalendarEvent);
  const series = Array.from({ length: 60 }, (_, i) => day(i + 1, { recurring: true, recurringEventId: "s", originalStart: { dateTime: new Date(2030, 0, i + 1, 10).toISOString() } }));

  it("gives the 40 best results", async () => {
    searchEvents.mockResolvedValue(series);
    const { shown } = await shownFrom([home]);
    expect(shown().map((e) => e.id)).toEqual(series.slice(0, 40).map((e) => e.id));
  });

  it("the days of a series just deleted take no room from the other matches", async () => {
    searchEvents.mockResolvedValue([...series, day(300)]);
    const { scope, shown } = await shownFrom([home]);
    await allSettled(deletionChosen, { scope, params: deletionFor(series[1], "following") });
    expect(shown().map((e) => e.id)).toEqual(["1", "300"]);
  });
});

describe("a meeting several accounts were invited to", () => {
  const primary = (account: string) => calendarRef(account, "primary");
  const calendar = (account: string) => ({ id: primary(account), account, name: account, accessRole: "owner" }) as Calendar;
  const copy = (account: string, more: Partial<CalendarEvent> = {}) =>
    asRead({
      id: `m-${account}`,
      calendarId: primary(account),
      iCalUID: "meeting",
      title: "Planning",
      start: new Date(2030, 0, 7, 10),
      end: new Date(2030, 0, 7, 11),
      ...more,
    } as CalendarEvent);
  const search = async () => {
    const found = await allSettled(searchFx, {
      scope: fork(),
      params: { query: "planning", calendars: [calendar("me@x"), calendar("work@x")], id: 1 },
    });
    return found.value as { results: CalendarEvent[]; cut: boolean };
  };

  it("is found once, with the Do not disturb mark of the other copy and the copy to change it in", async () => {
    searchEvents.mockImplementation(async (calendarId) => (calendarId.startsWith("me@x") ? [copy("me@x")] : [copy("work@x", { remindInQuiet: true })]));
    const { results: [meeting, ...rest], cut } = await search();
    expect(cut).toBe(false);
    expect(rest).toEqual([]);
    expect(meeting).toMatchObject({ calendarId: primary("me@x"), remindInQuiet: true, alsoIn: [{ calendarId: primary("work@x"), id: "m-work@x" }] });
  });

  it("found in two accounts, opens the copy of the one that organizes it, with the other to delete too", async () => {
    const owned = (account: string) => ({ ...calendar(account), owned: true as const });
    const guests = [{ email: "work@x", self: true }, { email: "kate@x" }];
    searchEvents.mockImplementation(async (calendarId) => (calendarId.startsWith("me@x") ? [copy("me@x", { organizerSelf: false })] : [copy("work@x", { attendees: guests })]));
    const found = await allSettled(searchFx, {
      scope: fork(),
      params: { query: "planning", calendars: [owned("me@x"), owned("work@x")], id: 1 },
    });
    const [meeting] = (found.value as { results: CalendarEvent[] }).results;
    expect(meeting.alsoIn).toEqual([expect.objectContaining({ calendarId: primary("me@x"), own: true })]);
    expect(meeting).toMatchObject({ calendarId: primary("work@x"), attendees: guests });
  });

  describe("deleted in Google while the list is open", () => {
    const mine = { ...calendar("me@x"), id: "me@x\u0000me@x", owned: true as const, selected: true };
    const goes = (...events: CalendarEvent[]) => ({ goes: events.map(({ calendarId, id }) => ({ calendarId, id, at: { run: "r", n: 1, wall: 1 } })), comes: [], touched: [] });

    it.each([
      ["of someone else, seen through another account", "ann@x", { accessRole: "reader" }],
      ["of one's own second account, which Google did not let go", "work@x", { owned: true as const }],
    ])("gives way to the living copy %s", async (_, whose, more) => {
      const theirs = { ...calendar("work@x"), id: `work@x\u0000${whose}`, selected: true, ...more } as Calendar;
      const [own, other] = [mine, theirs].map(({ id, account }) => copy(account, { calendarId: id }));
      searchEvents.mockImplementation(async (id) => [id === mine.id ? own : other]);
      const { scope, shown } = await shownFrom([mine, theirs]);
      expect(shown().map((e) => e.calendarId)).toEqual([mine.id]);
      await allSettled(eventsChanged, { scope, params: goes(own) });
      expect(shown().map((e) => e.calendarId)).toEqual([theirs.id]);
      await allSettled(eventsChanged, { scope, params: goes(other) });
      expect(shown()).toEqual([]);
    });

    it("leaves what the other calendars gave while one of them did not answer", async () => {
      const silent = calendar("work@x");
      const [first, second] = ["first", "second"].map((id) => copy("me@x", { calendarId: mine.id, id, iCalUID: id }));
      searchEvents.mockImplementation(async (id) => {
        if (id === mine.id) return [first, second];
        throw { kind: "network", message: "offline" };
      });
      const { scope, shown } = await shownFrom([mine, silent]);
      expect(shown()).toEqual([first, second]);
      await allSettled(eventsChanged, { scope, params: goes(first) });
      expect(shown()).toEqual([second]);
    });

    it("leaves the others in their order, up to 40, and none from after the end of an answer Google cut short", async () => {
      const at = (id: string, start: Date) => copy("me@x", { calendarId: mine.id, id, iCalUID: id, start, end: new Date(+start + 60_000) });
      const coming = Array.from({ length: 60 }, (_, minute) => at(`m${minute}`, new Date(2030, 0, 6, 0, minute)));
      const past = at("past", new Date(2020, 0, 1));
      searchEvents.mockResolvedValue([past, ...coming]);
      // the app asks for ten pages: the fiftieth match is m48
      google.page = 5;
      const { scope, shown } = await shownFrom([mine]);
      expect(shown()).toEqual(coming.slice(0, 40));
      await allSettled(eventsChanged, { scope, params: goes(...coming.slice(3, 13)) });
      expect(shown()).toEqual([...coming.slice(0, 3), ...coming.slice(13, 48), past]);
    });
  });

  it("keeps the copies of one meeting together within the 40 results", async () => {
    const earlier = Array.from({ length: 39 }, (_, i) =>
      copy("me@x", { id: `e${i}`, iCalUID: `e${i}`, start: new Date(2030, 0, 6, 0, i), end: new Date(2030, 0, 6, 1, i) }),
    );
    searchEvents.mockImplementation(async (calendarId) => (calendarId.startsWith("me@x") ? [...earlier, copy("me@x")] : [copy("work@x", { remindInQuiet: true })]));
    const { shown } = await shownFrom(["me@x", "work@x"].map((account) => ({ ...calendar(account), selected: true })));
    expect(shown()).toHaveLength(40);
    expect(shown()[39]).toMatchObject({ calendarId: primary("me@x"), remindInQuiet: true, alsoIn: [{ calendarId: primary("work@x") }] });
  });

  it("shows nothing after the last match of a calendar whose matches Google cut short, so no meeting comes without its copy", async () => {
    const on = (account: string, day: number) =>
      copy(account, { id: `m${day}-${account}`, start: new Date(2030, 0, day, 10), end: new Date(2030, 0, day, 11) });
    // the app asks for ten pages: the tenth match of the first calendar is on the 8th
    google.page = 1;
    const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    searchEvents.mockImplementation(async (calendarId) => (calendarId.startsWith("me@x") ? days(-1, 9).map((day) => on("me@x", day)) : days(7, 9).map((day) => on("work@x", day))));
    const { results, cut } = await search();
    expect(results.map((e) => e.id)).toEqual(days(-1, 7).map((day) => `m${day}-me@x`));
    expect(results.at(-1)?.alsoIn?.map((c) => c.id)).toEqual(["m7-work@x"]);
    expect(cut).toBe(true);
  });
});
