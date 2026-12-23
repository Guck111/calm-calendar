// The order of answers: Google does the changes one after another, the answers may come in any order
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarRef } from "./ref";
import { toCalendarEvent, type RawEvent } from "./google-events";
import { fromOf, inOneMessage, isFrom, NO_VERSIONS, onEventsChanged, settled, versionsOf, type Come, type EventsChanged, type Moment, type Versions } from "./changes";
import { moment } from "./changes.test-utils";
import { logError } from "@/shared/lib/log";
import type { CalendarEvent } from "./types";
import { withChange, type EventsByCalendar } from "./written";

vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<object>()), logError: vi.fn() }));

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
/** the name of a hidden field in a request */
const hidden = (...names: string[]) => ["extendedProperties", ...names].join("\u0000");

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
    const kept = Object.entries({ ...(extendedProperties !== null && state.extendedProperties?.private), ...extendedProperties?.private }).filter(([, value]) => value !== null);
    const { extendedProperties: _, ...others } = state;
    state = { ...others, ...rest, ...(rest.conferenceData ? { hangoutLink: "https://meet.google.com/abc-defg-hij" } : {}), ...(kept.length ? { extendedProperties: { private: Object.fromEntries(kept) } } : {}), ...(changesIt ? { updated: new Date(version).toISOString() } : {}) };
    const sent = Object.keys(rest).concat(reminders ? ["reminders"] : [], extendedProperties === null ? ["extendedProperties"] : [], Object.keys(extendedProperties?.private ?? {}).map((key) => hidden("private", key)));
    return { calendarId: account === ME ? MINE : AT_WORK, raw: { ...state, reminders: own[account] }, sent, began: moment(NOW + i), at: moment(NOW + 100) };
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
    const drag: Come = { calendarId: MINE, raw: raw({ ...writes.drag.body, reminders: popup(45), updated: new Date(NOW + 5000).toISOString() }), sent: ["start", "end"], began: first.at, at: moment(NOW + 5000) };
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
    const [red, blue] = answers.map((come) => ({ ...come, began: moment(NOW) }));
    const { versions } = settled(NO_VERSIONS, message({ comes: [red] }), nothingSaved);
    expect(settled(versions, message({ comes: [blue] }), nothingSaved).change.comes[0].raw.colorId).toBe("9");
    const [ten, thirty] = atGoogle([writes["10 minutes"], writes["30 minutes"]], true).answers.map((come) => ({ ...come, began: moment(NOW) }));
    const { versions: withTen } = settled(NO_VERSIONS, message({ comes: [ten] }), nothingSaved);
    expect(settled(withTen, message({ comes: [thirty] }), nothingSaved).change.comes[0].raw.reminders).toEqual(popup(30));
  });

  it("an answer of the same version leaves nothing in the event but the fields of Google", () => {
    const { answers: [title, travel] } = atGoogle([writes.title, writes.travel], true);
    const { versions } = settled(NO_VERSIONS, message({ comes: [title] }), nothingSaved);
    const { raw: event } = settled(versions, message({ comes: [travel] }), nothingSaved).change.comes[0];
    expect(event.extendedProperties?.private).toEqual({ calmTravelMinutes: "15" });
    expect(Object.keys(event).filter((field) => field.includes("extendedProperties"))).toEqual(["extendedProperties"]);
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
    const carried = { goes: [{ calendarId: MINE, id: "s_12", at: moment(NOW) }], split, comes: [{ calendarId: MINE, raw: day("t", 12), sent: [], began: moment(NOW), at: moment(NOW) }] };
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
    const answer = { calendarId: MINE, sent: ["attendeesOmitted", "attendees"], began: moment(NOW), at: moment(NOW), raw: raw({ attendeesOmitted: true, attendees: [me], updated: new Date(NOW).toISOString() }) };
    const { change } = settled(NO_VERSIONS, message({ comes: [answer] }), () => raw({ attendees: guests }));
    expect(change.comes[0].raw.attendees).toEqual([me, guests[1]]);
  });
});

describe("an event deleted, moved away or cut off", () => {
  const come = (over: Partial<Come> = {}): Come => ({ calendarId: MINE, raw: raw(), sent: ["colorId"], began: moment(NOW - 50), at: moment(NOW), ...over });
  const after = (before: Partial<EventsChanged>, late: Come) =>
    settled(settled(NO_VERSIONS, message(before), nothingSaved).versions, message({ comes: [late] }), nothingSaved).change.comes.length;
  const day = (d: number, over: Partial<RawEvent> = {}) => raw({ id: `s_${d}`, recurringEventId: "s", originalStartTime: time(d), start: time(d), ...over });

  it("does not come back with an answer to a change begun before that, in the calendar of either account", () => {
    const gone = { goes: [{ calendarId: MINE, id: "e", at: moment(NOW) }] };
    expect(after(gone, come())).toBe(0);
    expect(after(gone, come({ calendarId: AT_WORK }))).toBe(0);
    expect(after(gone, come({ calendarId: OTHER }))).toBe(1);
    expect(after(gone, come({ raw: raw({ id: "f" }) }))).toBe(1);
    expect(after({ goes: [{ calendarId: MINE, id: "s", at: moment(NOW) }] }, come({ raw: day(11) }))).toBe(0);
  });

  it("comes back with a change begun after it, or once the clock was set back before it", () => {
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW) }] }, come({ began: moment(NOW) }))).toBe(1);
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW + 1, "widget") }] }, come())).toBe(1);
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW, "widget") }] }, come())).toBe(0);
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW - 50, "widget") }] }, come())).toBe(1);
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW - 60, "widget") }] }, come())).toBe(1);
    // in one window the count tells, wherever the clock went
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW - 9000, "main", 7) }] }, come({ began: moment(NOW, "main", 6) }))).toBe(0);
    expect(after({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW, "main", 7) }] }, come({ began: moment(NOW - 9000, "main", 8) }))).toBe(1);
  });

  it("is remembered as long as an answer can be late, not longer", () => {
    const events = (versions: Versions) => [Object.keys(versions.events).length, versions.gone.length];
    const { versions } = settled(NO_VERSIONS, message({ goes: [{ calendarId: MINE, id: "f", at: moment(NOW) }], comes: [come()] }), nothingSaved);
    expect(events(settled(versions, message({}), nothingSaved, NOW + 3_599_999).versions)).toEqual([1, 1]);
    expect(events(settled(versions, message({}), nothingSaved, NOW + 3_600_000).versions)).toEqual([0, 0]);
  });

  it("moved to another calendar, leaves the first one also when its answer is late, and is in every place of the new one", () => {
    const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
    const move = come({ calendarId: OTHER, from: MINE, raw: raw({ updated: at(1) }) });
    const read = raw({ summary: "Changed since", updated: at(2), reminders: popup(5) });
    const places = { [MINE]: [placedIn(MINE, raw())], [OTHER]: [] };
    const { change } = settled(NO_VERSIONS, message({ comes: [move] }), () => read);
    expect(withChange(places, change)[MINE]).toEqual([]);
    expect(withChange(places, change)[OTHER].map(seen)).toMatchObject([{ title: "Changed since", reminders: [5] }]);
    // a read of the new calendar that was not saved, as for the reminders, has a later change already
    const readSince = { ...places, [OTHER]: [placedIn(OTHER, read)] };
    const after = withChange(readSince, settled(NO_VERSIONS, message({ comes: [move] }), nothingSaved).change);
    expect([after[MINE], after[OTHER].map(seen)]).toMatchObject([[], [{ title: "Changed since", reminders: [5] }]]);
    // the time in the answer is of a change before the move, so it says nothing of the event in the first calendar
    const later = { ...places, [MINE]: [placedIn(MINE, raw({ updated: at(5) }))] };
    const moved = withChange(later, settled(NO_VERSIONS, message({ comes: [move] }), nothingSaved).change);
    expect([moved[MINE], moved[OTHER].length]).toEqual([[], 1]);
    // deleted there before the answer came
    const gone = settled(settled(NO_VERSIONS, message({ goes: [{ calendarId: OTHER, id: "e", at: moment(NOW) }] }), nothingSaved).versions, message({ comes: [move] }), nothingSaved);
    expect(withChange(places, gone.change)).toEqual({ [MINE]: [], [OTHER]: [] });
    // the same with an answer about another event in the message
    const both = settled(gone.versions, message({ comes: [move, come({ raw: raw({ id: "f" }) })] }), nothingSaved);
    expect(withChange(places, both.change)[MINE].map((e) => e.id)).toEqual(["f"]);
  });

  it("moved to another calendar and time, takes the copies of the meeting in the other accounts along", () => {
    const places = { [MINE]: [placedIn(MINE, raw())], [OTHER]: [], [AT_WORK]: [placedIn(AT_WORK, raw({ id: "copy" }))] };
    const move = come({ calendarId: OTHER, from: MINE, raw: raw({ start: time(12), end: time(12, 13), updated: new Date(NOW).toISOString() }) });
    const { change } = settled(NO_VERSIONS, message({ comes: [move] }), nothingSaved);
    expect(withChange(places, change)[AT_WORK].map((e) => e.start.getDate())).toEqual([12]);
  });

  it("moved to a calendar only the other account has saved, with a late answer, keeps its own reminders", () => {
    const newer = raw({ summary: "Changed since", updated: new Date(NOW).toISOString(), reminders: undefined });
    const move = come({ calendarId: OTHER, from: MINE, raw: raw({ reminders: popup(10) }) });
    const { change } = settled(NO_VERSIONS, message({ comes: [move] }), () => newer);
    expect(change.comes.map((c) => [c.raw.summary, c.raw.reminders])).toEqual([["Changed since", popup(10)]]);
  });

  it("an answer of the version known has the reminders of Google, not the ones saved before", () => {
    const { change } = settled(NO_VERSIONS, message({ comes: [come({ raw: raw({ reminders: popup(10) }) })] }), () => raw({ reminders: popup(5) }));
    expect(change.comes.map((c) => c.raw.reminders)).toEqual([popup(10)]);
  });

  it("moved to another calendar, is not put back into the first one", () => {
    const moved = { comes: [come({ calendarId: OTHER, from: MINE, began: moment(NOW - 100) })] };
    expect(after(moved, come())).toBe(0);
    expect(after(moved, come({ calendarId: OTHER }))).toBe(1);
  });

  it("of a series that was cut: the days from the cut on, by their place in it", () => {
    const cut = { goes: [{ calendarId: MINE, series: "s", from: { at: new Date(2026, 10, 11, 12).getTime() }, at: moment(NOW) }] };
    expect(after(cut, come({ raw: day(11) }))).toBe(0);
    expect(after(cut, come({ raw: day(12, { start: time(9) }) }))).toBe(0);
    expect(after(cut, come({ raw: day(10, { start: time(14) }) }))).toBe(1);
    expect(after(cut, come({ raw: day(12), began: moment(NOW) }))).toBe(1);
    expect(after(cut, come({ raw: day(12, { recurringEventId: "t" }) }))).toBe(1);
  });

  it("is forgotten when its account signs out, with the reminders it set", () => {
    const written = settled(NO_VERSIONS, message({ comes: [come()] }), nothingSaved).versions;
    expect(Object.keys(written.events)).toHaveLength(1);
    const mine = settled(written, message({ goes: [{ calendarId: MINE, id: "e", at: moment(NOW) }, { calendarId: MINE, series: "s", from: { at: NOW }, at: moment(NOW) }] }), nothingSaved).versions;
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
    // a day of a timed series made an all-day event keeps its place
    expect(fromOf(time(12), new Date(2026, 10, 10), undefined, true)).toEqual({ at: new Date(2026, 10, 12, 12).getTime() });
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

  const at = (wall: number) => expect.objectContaining({ wall }) as Moment;

  it("is told once, when it ends, with what each request sent and when", async () => {
    const { messages } = await heard(async ({ send }) => {
      await send(MINE, "GET", "/e");
      await send(MINE, "PATCH", "/e", undefined, { summary: "x", extendedProperties: { private: { a: "1", "b.c": "2" }, shared: { d: "3" } } });
      await send(MINE, "POST", "/e/move", { destination: "other" });
    }, () => raw());
    expect(messages).toEqual([{
      goes: [], touched: [],
      comes: [
        { calendarId: MINE, raw: raw(), sent: ["summary", hidden("private", "a"), hidden("private", "b.c"), hidden("shared", "d")], began: at(NOW + 10), at: at(NOW + 20) },
        { calendarId: OTHER, from: MINE, raw: expect.objectContaining({ id: "e", summary: "Lunch" }) as RawEvent, sent: [], began: at(NOW + 20), at: at(NOW + 30) },
      ],
    }]);
    const counts = messages[0].comes.flatMap(({ began, at: answered }) => [began.n, answered.n]);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(new Set(counts).size).toBe(4);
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
    expect(messages[0].goes).toEqual([{ calendarId: MINE, id: "s", at: at(NOW + 50) }]);
    expect(messages[0].comes.map(({ calendarId, raw: { id } }) => [calendarId, id])).toEqual([[OTHER, "s_3"]]);
    expect(messages[0].touched).toEqual([{ calendarIds: [MINE], id: "s" }]);
  });

  it("only Google's answer that a deletion was made before says that the event is gone: 404 may be about the calendar", async () => {
    const told = async (method: "PATCH" | "DELETE" | "POST", suffix: string, status: number, destination?: string) =>
      (await heard(({ send }) => send(MINE, method, suffix, destination ? { destination } : undefined, {}), () => new Error(String(status)))).messages[0];
    expect((await told("DELETE", "/a%2Fb", 410)).goes).toMatchObject([{ calendarId: MINE, id: "a/b" }]);
    for (const [method, status] of [["DELETE", 404], ["DELETE", 403], ["PATCH", 404], ["PATCH", 410]] as const) {
      expect(await told(method, "/e", status)).toEqual({ goes: [], comes: [], touched: [{ calendarIds: [MINE], id: "e" }] });
    }
    expect(await told("POST", "/e/move", 404, "other")).toEqual({ goes: [], comes: [], touched: [{ calendarIds: [MINE, OTHER], id: "e" }] });
    expect(await told("POST", "", 404)).toEqual({ goes: [], comes: [], touched: [{ calendarIds: [MINE] }] });
  });

  it("the answer to a move, which is of the calendar left, is told as the event in the new one", async () => {
    const answer = raw({ status: "cancelled", organizer: { email: "other" }, reminders: popup(45) });
    const { messages: [told] } = await heard(({ send }) => send(MINE, "POST", "/e/move", { destination: "other" }), () => answer);
    expect(told.comes).toMatchObject([{ calendarId: OTHER, from: MINE, raw: { ...answer, status: "confirmed", organizer: { email: "other", self: true }, reminders: { useDefault: true } } }]);
  });

  it("names a calendar the write only read, once", async () => {
    const { messages: [told] } = await heard(async ({ send, touch }) => {
      touch(OTHER);
      touch(OTHER);
      await send(MINE, "PATCH", "/e", undefined, {});
      touch(MINE);
    }, () => null);
    expect(told.touched).toEqual([{ calendarIds: [OTHER] }, { calendarIds: [MINE], id: "e" }]);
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
    for (const [value, names] of [[null, ["extendedProperties"]], [{}, []], [{ private: null, shared: { a: null } }, [hidden("private"), hidden("shared", "a")]]] as const) {
      const { messages: [told], outcome } = await heard(({ send }) => send(MINE, "PATCH", "/e", undefined, { ...cleared, extendedProperties: value }), () => raw());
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
