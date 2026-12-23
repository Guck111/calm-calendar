// The order of answers: Google does the changes one after another, the answers may come in any order
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarRef, toCalendarEvent, type RawEvent } from "./calendar";
import { fromOf, inOneMessage, isFrom, NO_VERSIONS, onEventsChanged, settled, versionsOf, type Come, type EventsChanged, type Versions } from "./changes";
import { logError } from "../lib/log";
import type { CalendarEvent } from "./types";
import { withChange, type EventsByCalendar } from "./written";

vi.mock("../lib/log", async (original) => ({ ...(await original<object>()), logError: vi.fn() }));

const [ME, WORK] = ["me@x", "work@x"];
/** one calendar of two accounts */
const [MINE, AT_WORK] = [ME, WORK].map((account) => calendarRef(account, "team@group"));
const OTHER = calendarRef(ME, "other");
const NOW = new Date(2026, 10, 9, 8).getTime();
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const time = (day: number, hour = 12) => ({ dateTime: new Date(2026, 10, day, hour).toISOString() });
const popup = (minutes: number) => ({ useDefault: false, overrides: [{ method: "popup", minutes }] });
const raw = (over: Partial<RawEvent> = {}): RawEvent =>
  ({ id: "e", iCalUID: "e@g", summary: "Lunch", start: time(10), end: time(10, 13), reminders: { useDefault: true }, updated: new Date(NOW - 1000).toISOString(), ...over });
const placedIn = (calendarId: string, event: RawEvent) => toCalendarEvent(calendarId, event) as CalendarEvent;
const orders = <T>(list: T[]): T[][] =>
  list.length < 2 ? [list] : list.flatMap((x, i) => orders(list.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));
const message = (over: Partial<EventsChanged>): EventsChanged => ({ goes: [], comes: [], touched: [], ...over });
const nothingSaved = () => undefined;

type Write = { body: Partial<RawEvent>; account?: string };
const seen = (e: CalendarEvent) => ({ day: e.start.getDate(), title: e.title, color: e.colorId, travel: e.travelMinutes, quiet: e.remindInQuiet, call: e.meeting?.url, reminders: e.reminders });

/** Google does the writes in the order they were sent. sameVersion: too fast for its clock */
const atGoogle = (writes: Write[], sameVersion: boolean) => {
  let state = raw();
  const own: Record<string, RawEvent["reminders"]> = { [ME]: raw().reminders, [WORK]: raw().reminders };
  let version = NOW;
  const answers = writes.map(({ body, account = ME }, i): Come => {
    const { reminders, extendedProperties, ...rest } = body;
    if (reminders) own[account] = reminders;
    const changesIt = Object.keys(body).some((field) => field !== "reminders");
    if (changesIt && !(sameVersion && version > NOW)) version++;
    // Google takes a hidden field sent as null away, and leaves out what is empty
    const hidden = Object.entries({ ...(extendedProperties !== null && state.extendedProperties?.private), ...extendedProperties?.private }).filter(([, value]) => value !== null);
    const { extendedProperties: _, ...others } = state;
    state = { ...others, ...rest, ...(rest.conferenceData ? { hangoutLink: "https://meet.google.com/abc-defg-hij" } : {}), ...(hidden.length ? { extendedProperties: { private: Object.fromEntries(hidden) } } : {}), ...(changesIt ? { updated: new Date(version).toISOString() } : {}) };
    const sent = Object.keys(rest).concat(reminders ? ["reminders"] : [], extendedProperties === null ? ["extendedProperties"] : [], Object.keys(extendedProperties?.private ?? {}).map((key) => `extendedProperties.private.${key}`));
    return { calendarId: account === ME ? MINE : AT_WORK, raw: { ...state, reminders: own[account] }, sent, began: NOW + i, at: NOW + 100 };
  });
  return { answers, end: { [MINE]: { ...state, reminders: own[ME] }, [AT_WORK]: { ...state, reminders: own[WORK] } } };
};

describe("changes of one event answered in any order", () => {
  const writes: Record<string, Write> = {
    drag: { body: { start: time(18), end: time(18, 13) } },
    further: { body: { start: time(25), end: time(25, 13) } },
    red: { body: { colorId: "11" } },
    blue: { body: { colorId: "9" } },
    title: { body: { summary: "Dinner" } },
    travel: { body: { extendedProperties: { private: { calmTravelMinutes: "15" } } } },
    quiet: { body: { extendedProperties: { private: { calmRemindInQuiet: "1" } } } },
    "no travel": { body: { extendedProperties: { private: { calmTravelMinutes: null as never } } } },
    "nothing hidden": { body: { extendedProperties: null as never } },
    call: { body: { conferenceData: { conferenceId: "abc" } as never } },
    "title and 10 minutes": { body: { summary: "Dinner", reminders: popup(10) } },
    "10 minutes": { body: { reminders: popup(10) } },
    "30 minutes": { body: { reminders: popup(30) } },
    "a drag at work": { body: { start: time(18), end: time(18, 13) }, account: WORK },
    "20 minutes at work": { body: { reminders: popup(20) }, account: WORK },
  };

  describe.each([["a version each", false], ["one version", true]])("Google gives them %s", (_, sameVersion) => {
    it.each([
      ["drag", "red"], ["red", "blue"], ["drag", "further"], ["travel", "quiet"], ["quiet", "title", "travel"], ["travel", "no travel"], ["title", "travel"], ["call", "title"], ["title", "call"], ["drag", "10 minutes"], ["title and 10 minutes", "drag"], ["10 minutes", "drag"],
      ["10 minutes", "30 minutes"], ["10 minutes", "a drag at work"], ["a drag at work", "10 minutes"], ["10 minutes", "20 minutes at work"],
      ["drag", "10 minutes", "20 minutes at work"], ["10 minutes", "20 minutes at work", "drag"], ["20 minutes at work", "10 minutes", "a drag at work"],
      ["travel", "nothing hidden"], ["nothing hidden", "quiet"], ["travel", "nothing hidden", "quiet"],
      ["drag", "red", "10 minutes"], ["10 minutes", "drag", "30 minutes"], ["red", "10 minutes", "blue"], ["20 minutes at work", "drag", "10 minutes"],
    ])("%s, %s, %s", (...names) => {
      const { answers, end } = atGoogle(names.flatMap((name) => writes[name] ?? []), sameVersion);
      for (const order of orders(answers)) {
        /** two weeks read apart: the event is in one of them */
        let places: EventsByCalendar = { [MINE]: [placedIn(MINE, raw())], [AT_WORK]: [placedIn(AT_WORK, raw())] };
        let versions: Versions = NO_VERSIONS;
        for (const come of order) {
          const made = settled(versions, message({ comes: [come] }), nothingSaved);
          versions = made.versions;
          places = withChange(places, made.change);
        }
        for (const calendar of [MINE, AT_WORK]) {
          expect(places[calendar].map(seen), order.map((come) => come.sent.join()).join(" then ")).toEqual([seen(placedIn(calendar, end[calendar]))]);
        }
      }
    });
  });

  it("an event dragged out of the days that are held is put where it is, with its new color", () => {
    const { answers: [red, drag] } = atGoogle([writes.red, writes.drag], true);
    for (const order of [[red, drag], [drag, red]]) {
      let versions = NO_VERSIONS;
      let last: Come[] = [];
      for (const come of order) {
        const made = settled(versions, message({ comes: [come] }), nothingSaved);
        [versions, last] = [made.versions, made.change.comes];
      }
      // a place that does not have the event any more takes it from the message alone
      expect(withChange({ [MINE]: [] }, message({ comes: last }))[MINE].map(seen)).toMatchObject([{ day: 18, color: "11" }]);
    }
  });

  it("is not older than what the calendar gave since: the newest of the saved answers and of what this window wrote counts", () => {
    const { answers: [red] } = atGoogle([writes.red], false);
    const read = raw({ summary: "Changed elsewhere", updated: new Date(NOW + 60_000).toISOString() });
    expect(settled(NO_VERSIONS, message({ comes: [red] }), () => read).change.comes).toEqual([]);
    const later = settled(NO_VERSIONS, message({ comes: [{ ...red, raw: { ...red.raw, updated: new Date(NOW + 90_000).toISOString() } }] }), () => read);
    expect(later.change.comes).toHaveLength(1);
    expect(settled(later.versions, message({ comes: [{ ...red, raw: read }] }), () => raw()).change.comes).toEqual([]);
  });

  it("the reminders set elsewhere since an earlier change here stay with the next one", () => {
    const first = atGoogle([writes["10 minutes"]], false).answers[0];
    const { versions } = settled(NO_VERSIONS, message({ comes: [first] }), nothingSaved);
    const drag: Come = { calendarId: MINE, raw: raw({ ...writes.drag.body, reminders: popup(45), updated: new Date(NOW + 5000).toISOString() }), sent: ["start", "end"], began: first.at, at: NOW + 5000 };
    expect(settled(versions, message({ comes: [drag] }), nothingSaved).change.comes[0].raw.reminders).toEqual(popup(45));
  });

  it("an older answer brings the reminders its request set, and nothing else of it", () => {
    const { answers: [form] } = atGoogle([writes["title and 10 minutes"]], false);
    const read = raw({ summary: "Changed elsewhere", updated: new Date(NOW + 60_000).toISOString() });
    const { change } = settled(NO_VERSIONS, message({ comes: [form] }), () => read);
    expect(change.comes[0].raw).toMatchObject({ summary: "Changed elsewhere", reminders: popup(10) });
  });

  it("of two changes of one field that left in the same millisecond the last answer counts", () => {
    const { answers } = atGoogle([writes.red, writes.blue], true);
    const [red, blue] = answers.map((come) => ({ ...come, began: NOW }));
    const { versions } = settled(NO_VERSIONS, message({ comes: [red] }), nothingSaved);
    expect(settled(versions, message({ comes: [blue] }), nothingSaved).change.comes[0].raw.colorId).toBe("9");
    const [ten, thirty] = atGoogle([writes["10 minutes"], writes["30 minutes"]], true).answers.map((come) => ({ ...come, began: NOW }));
    const { versions: withTen } = settled(NO_VERSIONS, message({ comes: [ten] }), nothingSaved);
    expect(settled(withTen, message({ comes: [thirty] }), nothingSaved).change.comes[0].raw.reminders).toEqual(popup(30));
  });

  it("an answer of the same version leaves nothing in the event but the fields of Google", () => {
    const { answers: [title, travel] } = atGoogle([writes.title, writes.travel], true);
    const { versions } = settled(NO_VERSIONS, message({ comes: [title] }), nothingSaved);
    const { raw: event } = settled(versions, message({ comes: [travel] }), nothingSaved).change.comes[0];
    expect(event.extendedProperties?.private).toEqual({ calmTravelMinutes: "15" });
    expect(Object.keys(event).filter((field) => field.includes("."))).toEqual([]);
  });

  it("each event is measured by what is known of itself", () => {
    const { answers: [red] } = atGoogle([writes.red], true);
    const { versions } = settled(NO_VERSIONS, message({ comes: [red] }), nothingSaved);
    for (const other of [{ ...red, raw: { ...red.raw, id: "f", summary: "Other" } }, { ...red, calendarId: OTHER, raw: { ...red.raw, summary: "Other" } }]) {
      expect(settled(versions, message({ comes: [other] }), nothingSaved).change.comes[0].raw.summary).toBe("Other");
    }
  });

  it("a message put in twice changes nothing more: the days it brought do not take the old ones away", () => {
    const day = (series: string, d: number) => raw({ id: `${series}_${d}`, recurringEventId: series, originalStartTime: time(d), start: time(d), end: time(d, 13) });
    const split = { calendarId: MINE, series: "s", from: { at: new Date(2026, 10, 11, 12).getTime() }, into: "t" };
    const carried = { goes: [{ calendarId: MINE, id: "s_12", at: NOW }], split, comes: [{ calendarId: MINE, raw: day("t", 12), sent: [], began: NOW, at: NOW }] };
    const ids = (places: EventsByCalendar) => places[MINE].map((e) => e.id).sort();
    const before = { [MINE]: [10, 11, 12, 13].map((d) => placedIn(MINE, day("s", d))), [OTHER]: [placedIn(OTHER, day("s", 13))] };
    const once = withChange(before, message(carried));
    expect(ids(once)).toEqual(["s_10", "s_11", "s_13", "t_12"]);
    expect(ids(withChange(once, message(carried)))).toEqual(ids(once));
    const read = withChange({ ...once, [MINE]: [...once[MINE], placedIn(MINE, day("t", 13))] }, message(carried));
    expect(ids(read)).toEqual(["s_10", "t_12", "t_13"]);
    expect(read[OTHER]).toHaveLength(1);
  });

  it("the guests Google left out of an answer stay", () => {
    const guests = [{ email: ME, self: true, responseStatus: "needsAction" as const }, { email: "anna@y" }];
    const me = { ...guests[0], responseStatus: "accepted" as const };
    const answer = { calendarId: MINE, sent: ["attendeesOmitted", "attendees"], began: NOW, at: NOW, raw: raw({ attendeesOmitted: true, attendees: [me], updated: new Date(NOW).toISOString() }) };
    const { change } = settled(NO_VERSIONS, message({ comes: [answer] }), () => raw({ attendees: guests }));
    expect(change.comes[0].raw.attendees).toEqual([me, guests[1]]);
  });
});

describe("an event deleted, moved away or cut off", () => {
  const come = (over: Partial<Come> = {}): Come => ({ calendarId: MINE, raw: raw(), sent: ["colorId"], began: NOW - 50, at: NOW, ...over });
  const after = (before: Partial<EventsChanged>, late: Come) =>
    settled(settled(NO_VERSIONS, message(before), nothingSaved).versions, message({ comes: [late] }), nothingSaved).change.comes.length;
  const day = (d: number, over: Partial<RawEvent> = {}) => raw({ id: `s_${d}`, recurringEventId: "s", originalStartTime: time(d), start: time(d), ...over });

  it("does not come back with an answer to a change begun before that, in the calendar of either account", () => {
    const gone = { goes: [{ calendarId: MINE, id: "e", at: NOW }] };
    expect(after(gone, come())).toBe(0);
    expect(after(gone, come({ calendarId: AT_WORK }))).toBe(0);
    expect(after(gone, come({ calendarId: OTHER }))).toBe(1);
    expect(after(gone, come({ raw: raw({ id: "f" }) }))).toBe(1);
    expect(after({ goes: [{ calendarId: MINE, id: "s", at: NOW }] }, come({ raw: day(11) }))).toBe(0);
    expect(after({ goes: [{ calendarId: MINE, id: "s", alone: true, at: NOW }] }, come({ raw: day(11) }))).toBe(1);
  });

  it("comes back with a change begun after it, or once the clock was set back before it", () => {
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: NOW }] }, come({ began: NOW }))).toBe(1);
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: NOW + 1 }] }, come())).toBe(1);
  });

  it("is remembered as long as an answer can be late, not longer", () => {
    const events = (versions: Versions) => [Object.keys(versions.events).length, versions.gone.length];
    const { versions } = settled(NO_VERSIONS, message({ goes: [{ calendarId: MINE, id: "f", at: NOW }], comes: [come()] }), nothingSaved);
    expect(events(settled(versions, message({}), nothingSaved, NOW + 3_599_999).versions)).toEqual([1, 1]);
    expect(events(settled(versions, message({}), nothingSaved, NOW + 3_600_000).versions)).toEqual([0, 0]);
  });

  it("moved to another calendar, is not put back into the first one", () => {
    const moved = { comes: [come({ calendarId: OTHER, from: MINE, began: NOW - 100 })] };
    expect(after(moved, come())).toBe(0);
    expect(after(moved, come({ calendarId: OTHER }))).toBe(1);
  });

  it("of a series that was cut: the days from the cut on, by their place in it", () => {
    const cut = { goes: [{ calendarId: MINE, series: "s", from: { at: new Date(2026, 10, 11, 12).getTime() }, at: NOW }] };
    expect(after(cut, come({ raw: day(11) }))).toBe(0);
    expect(after(cut, come({ raw: day(12, { start: time(9) }) }))).toBe(0);
    expect(after(cut, come({ raw: day(10, { start: time(14) }) }))).toBe(1);
    expect(after(cut, come({ raw: day(12), began: NOW }))).toBe(1);
    expect(after(cut, come({ raw: day(12, { recurringEventId: "t" }) }))).toBe(1);
  });

  it("is forgotten when its account signs out, with the reminders it set", () => {
    const written = settled(NO_VERSIONS, message({ comes: [come()] }), nothingSaved).versions;
    expect(Object.keys(written.events)).toHaveLength(1);
    const mine = settled(written, message({ goes: [{ calendarId: MINE, id: "e", at: NOW }, { calendarId: MINE, series: "s", from: { at: NOW }, at: NOW }] }), nothingSaved).versions;
    expect(versionsOf(mine, [])).toEqual(NO_VERSIONS);
    expect(versionsOf(mine, [WORK])).toEqual(NO_VERSIONS);
    expect(versionsOf(mine, [ME])).toEqual(mine);
    const [remind, drag] = atGoogle([{ body: { reminders: popup(10) } }, { body: { summary: "x" }, account: WORK }], false).answers;
    const both = [remind, drag].reduce((versions, c) => settled(versions, message({ comes: [c] }), nothingSaved).versions, NO_VERSIONS);
    expect(JSON.stringify(versionsOf(both, [WORK]))).not.toContain(ME);
    expect(Object.keys(versionsOf(both, [WORK]).events)).toHaveLength(1);
    const { answers } = atGoogle([{ body: { reminders: popup(10) } }, { body: { reminders: popup(20) }, account: WORK }], false);
    const each = answers.reduce((versions, c) => settled(versions, message({ comes: [c] }), nothingSaved).versions, NO_VERSIONS);
    expect(Object.values(versionsOf(each, [WORK]).events).flatMap(({ reminders }) => Object.keys(reminders))).toEqual([WORK]);
  });
});

describe("where a series is cut", () => {
  const placed = (planned: RawEvent["originalStartTime"], start: Date, allDay = false) => ({ id: "x", series: "s", planned, start, allDay });

  it("an all-day one at a day, whatever the zone; any other at its planned time, with the zone of a time without an offset", () => {
    expect(fromOf({ date: "2026-11-11" }, new Date(2026, 10, 12))).toEqual({ day: "2026-11-11" });
    expect(fromOf(undefined, new Date(2026, 10, 12), undefined, true)).toEqual({ day: "2026-11-12" });
    expect(fromOf({ dateTime: "2026-11-11T09:00:00" }, new Date(), "Asia/Tokyo")).toEqual({ at: Date.UTC(2026, 10, 11) });
    expect(fromOf(undefined, new Date(NOW))).toEqual({ at: NOW });
  });

  it("the days are told by their planned time or day", () => {
    const from = { day: "2026-11-11" };
    expect([10, 11, 12].map((d) => isFrom(from, placed({ date: `2026-11-${d}` }, new Date(2026, 10, 1), true)))).toEqual([false, true, true]);
    expect([10, 11].map((d) => isFrom(from, placed(undefined, new Date(2026, 10, d, 9))))).toEqual([false, true]);
    expect([11, 12, 13].map((h) => isFrom({ at: new Date(2026, 10, 11, 12).getTime() }, placed(time(11, h), new Date(2026, 10, 1))))).toEqual([false, true, true]);
    expect([10, 12].map((d) => isFrom({ at: new Date(2026, 10, 11, 12).getTime() }, placed(undefined, new Date(2026, 10, d), true)))).toEqual([false, true]);
  });
});

describe("one write of several requests", () => {
  const heard = async (run: Parameters<typeof inOneMessage>[1], request: (method: string, suffix: string) => unknown) => {
    const messages: EventsChanged[] = [];
    const stop = onEventsChanged((change) => messages.push(change));
    const outcome = await inOneMessage((async (_calendar: string, method: string, suffix: string) => {
      vi.setSystemTime(Date.now() + 10);
      const answer = request(method, suffix);
      if (answer instanceof Error) throw { kind: "google", status: Number(answer.message), message: answer.message };
      return answer;
    }) as never, run).catch((e: unknown) => e);
    stop();
    return { messages, outcome };
  };

  it("is told once, when it ends, with what each request sent and when", async () => {
    const { messages } = await heard(async ({ send }) => {
      await send(MINE, "GET", "/e");
      await send(MINE, "PATCH", "/e", undefined, { summary: "x", extendedProperties: { private: { a: "1", b: "2" }, shared: { d: "3" } } });
      await send(MINE, "POST", "/e/move", { destination: "other" });
    }, () => raw());
    expect(messages).toEqual([{
      goes: [], touched: [],
      comes: [
        { calendarId: MINE, raw: raw(), sent: ["summary", "extendedProperties.private.a", "extendedProperties.private.b", "extendedProperties.shared.d"], began: NOW + 10, at: NOW + 20 },
        { calendarId: OTHER, from: MINE, raw: raw(), sent: [], began: NOW + 20, at: NOW + 30 },
      ],
    }]);
  });

  it("what it made and took back is only gone, with the days of that series; an error is told too", async () => {
    const { messages, outcome } = await heard(async ({ send }) => {
      await send(MINE, "POST", "", undefined, {});
      await send(MINE, "PATCH", "/s_1", undefined, {});
      await send(MINE, "PATCH", "/s_2", undefined, {});
      await send(OTHER, "PATCH", "/s_3", undefined, {});
      await send(MINE, "DELETE", "/s");
      throw new Error("no");
    }, (method, suffix) => (method === "DELETE" ? null : raw(suffix ? { id: suffix.slice(1), recurringEventId: "s" } : { id: "s" })));
    expect(outcome).toEqual(new Error("no"));
    expect(messages).toHaveLength(1);
    expect(messages[0].goes).toEqual([{ calendarId: MINE, id: "s", at: NOW + 50 }]);
    expect(messages[0].comes.map(({ calendarId, raw: { id } }) => [calendarId, id])).toEqual([[OTHER, "s_3"]]);
    expect(messages[0].touched).toEqual([{ calendarIds: [MINE], id: "s" }]);
  });

  it("an event Google no longer has is gone; a move, a new event or another refusal says nothing of it", async () => {
    const gone = async (method: "PATCH" | "DELETE" | "POST", suffix: string, status: number, destination?: string) =>
      (await heard(({ send }) => send(MINE, method, suffix, destination ? { destination } : undefined, {}), () => new Error(String(status)))).messages[0];
    for (const status of [404, 410]) {
      expect((await gone("PATCH", "/a%2Fb", status)).goes).toMatchObject([{ calendarId: MINE, id: "a/b", alone: true }]);
      expect((await gone("DELETE", "/e", status)).goes).toEqual([{ calendarId: MINE, id: "e", at: expect.any(Number) as number }]);
      expect((await gone("POST", "/e/move", status, "other"))).toEqual({ goes: [], comes: [], touched: [{ calendarIds: [MINE, OTHER], id: "e" }] });
      expect((await gone("POST", "", status))).toEqual({ goes: [], comes: [], touched: [{ calendarIds: [MINE] }] });
    }
    expect((await gone("PATCH", "/e", 403)).goes).toEqual([]);
  });

  it("of a series whose fate is not known nothing is shown, its calendar is read again", async () => {
    const { messages: [told] } = await heard(async ({ send, leaveOut }) => {
      await send(MINE, "POST", "", undefined, {});
      await send(MINE, "PATCH", "/s_1", undefined, {});
      await send(MINE, "PATCH", "/e", undefined, {});
      leaveOut(MINE, "s");
    }, (_, suffix) => raw(suffix === "/e" ? {} : { id: suffix.slice(1) || "s", ...(suffix ? { recurringEventId: "s" } : {}) }));
    expect(told.comes.map(({ raw: { id } }) => id)).toEqual(["e"]);
    expect(told.touched).toEqual([{ calendarIds: [MINE], id: "s" }]);
  });

  it("a field cleared whole is told by its name", async () => {
    const cleared = { summary: null, attendees: null, attachments: [], conferenceData: null, reminders: { useDefault: true, overrides: null } };
    for (const [hidden, names] of [[null, ["extendedProperties"]], [{}, []], [{ private: null, shared: { a: null } }, ["extendedProperties.private", "extendedProperties.shared.a"]]] as const) {
      const { messages: [told], outcome } = await heard(({ send }) => send(MINE, "PATCH", "/e", undefined, { ...cleared, extendedProperties: hidden }), () => raw());
      expect(outcome).toEqual(raw());
      expect(told.comes[0].sent).toEqual([...Object.keys(cleared), ...names]);
      expect(told.touched).toEqual([]);
    }
  });

  it("a write Google has taken does not fail for what is noted of it: its calendar is read again", async () => {
    const strange = new Proxy({}, { ownKeys: () => { throw new Error("cannot be listed"); } });
    const { messages: [told], outcome } = await heard(({ send }) => send(MINE, "PATCH", "/e", undefined, strange), () => raw());
    expect(outcome).toEqual(raw());
    expect(told).toEqual({ goes: [], comes: [], touched: [{ calendarIds: [MINE], id: "e" }] });
    expect(vi.mocked(logError).mock.calls).toEqual([["a write is not noted", new Error("cannot be listed")]]);
    const deaf = onEventsChanged(() => { throw new Error("cannot be put in"); });
    const { messages, outcome: saved } = await heard(({ send }) => send(MINE, "PATCH", "/e", undefined, {}), () => raw());
    deaf();
    expect(saved).toEqual(raw());
    expect(messages).toHaveLength(1);
  });

  it("an answer without an event is nothing strange", async () => {
    const { messages: [told] } = await heard(({ send }) => send(MINE, "PATCH", "/e", undefined, {}), () => null);
    expect(told).toEqual({ goes: [], comes: [], touched: [{ calendarIds: [MINE], id: "e" }] });
    expect(logError).not.toHaveBeenCalled();
  });

  it("nothing is told of a write that asked Google for nothing, or once nobody listens", async () => {
    expect((await heard(({ send }) => send(MINE, "GET", "/e"), () => raw())).messages).toEqual([]);
    expect((await heard(async () => undefined, () => raw())).messages).toEqual([]);
  });
});
