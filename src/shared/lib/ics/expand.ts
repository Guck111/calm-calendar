// The events of a parsed .ics file on the needed days: recurrences expanded, with EXDATE, RDATE and moved occurrences
// (RECURRENCE-ID).
import type { CalendarEvent } from "@/shared/api/types";
import type { DateRange } from "@/shared/lib/date";
import { findMeeting, type Meeting } from "@/shared/lib/meeting";
import type { IcsCalendar, IcsEvent } from "./parse";
import { firstIndex } from "./first-index";
import { parseRule, ruleStarts } from "./rule";
import type { Steps } from "./rule-days";
import { addCalendarDays, DAY_MS, dayNumber, type Duration, durationSize, type IcsTime, timeAt, toInstant, wallStamp } from "./time";

/** the maximum number of occurrences we expand for one event */
const MAX_OCCURRENCES = 5000;

/** Steps through the repeats of one event, enough for a daily series of 130 years; and of all the events together, only the
 *  ones that lead to nothing on the needed days: 125,000 finished series of 60 repeats, more than a file has room for */
const EVENT_STEPS = 100_000;
const FILE_STEPS = 15_000_000;
/** a repeat takes a step for its period and one for its day */
const STEPS_SHOWN = 2;

const dayOf = (t: IcsTime): number => dayNumber(t.y, t.mo, t.d);

type Moments = { add: (t: IcsTime) => void; has: (t: IcsTime) => boolean };
/** Work that pauses often enough for the window to answer in between */
type Work<T> = Generator<undefined, T>;

/** Times to look up: two are the same at the same instant, or on the same date when one of them has no time */
function* momentSet(times: IcsTime[]): Work<Moments> {
  const all = new Set<number>();
  const wholeDays = new Set<number>();
  const instants = new Set<number>();
  const add = (t: IcsTime): void => {
    all.add(dayOf(t));
    if (t.time) instants.add(toInstant(t).getTime());
    else wholeDays.add(dayOf(t));
  };
  for (const t of times) {
    add(t);
    yield;
  }
  return {
    add,
    has: (t) =>
      t.time ? wholeDays.has(dayOf(t)) || (instants.size > 0 && instants.has(toInstant(t).getTime())) : all.has(dayOf(t)),
  };
}

/** Occurrence starts of the event that may touch the range (with a margin for the duration); added: the starts of its periods */
function* occurrenceStarts(e: IcsEvent, range: DateRange, durationMs: number, added: IcsTime[], fileSteps: Steps): Work<IcsTime[]> {
  const first = e.start;
  const rule = e.rrule ? parseRule(e.rrule) : null;
  const lastDay = Math.floor(range.end.getTime() / DAY_MS) + 2;
  const earliest = Math.floor((range.start.getTime() - Math.max(durationMs, 0)) / DAY_MS) - 2;
  const near = (t: IcsTime): boolean => {
    const day = dayOf(t);
    // Stryker disable next-line EqualityOperator: the days at both ends are the margin, nothing on them touches the range
    return day >= earliest && day <= lastDay;
  };
  const out = [first].filter(near);
  if (rule) {
    // Old occurrences count toward COUNT, but not toward the limit of returned dates.
    let remaining = MAX_OCCURRENCES - Number(dayOf(first) >= earliest);
    const steps: Steps = { left: Math.min(EVENT_STEPS, fileSteps.left) };
    const given = steps.left;
    for (const time of ruleStarts(first, rule, earliest, lastDay, steps)) {
      yield;
      if (!time) continue;
      out.push(time);
      if (--remaining === 0) break;
    }
    if (steps.left < 0 || remaining === 0) fileSteps.isOut = true;
    fileSteps.left -= Math.max(0, given - steps.left - STEPS_SHOWN * out.length) + (steps.zones ?? 0);
  }
  const more = [...e.rdates.filter(near), ...added];
  if (more.length) {
    const known = yield* momentSet(out);
    for (const time of more) {
      yield;
      if (known.has(time)) continue;
      known.add(time);
      out.push(time);
    }
  }
  // a long period that began far from the range may be taken out as well, by the clock of another zone too, where it is up to two days away
  // Stryker disable next-line ArithmeticOperator: the same days either way
  const addedDays = new Set(added.flatMap((t) => [-2, -1, 0, 1, 2].map((day) => dayOf(t) + day)));
  const removed = yield* momentSet(e.exdates.filter((t) => near(t) || addedDays.has(dayOf(t))));
  return out.filter((t) => !removed.has(t));
}

/** duration: DTEND, DURATION or the default (a day for all-day events, zero for the rest) */
const durationOf = (e: IcsEvent): Duration => {
  if (!e.start.time) {
    if (e.end && !e.end.time) return { ms: 0, days: Math.max(1, dayNumber(e.end.y, e.end.mo, e.end.d) - dayNumber(e.start.y, e.start.mo, e.start.d)) };
    return { ms: 0, days: Math.max(1, Math.round((e.durationMs ?? 0) / DAY_MS)) };
  }
  if (e.end) return { days: 0, ms: Math.max(0, toInstant(e.end).getTime() - toInstant(e.start).getTime()) };
  const days = Math.max(0, e.durationDays ?? 0);
  return { days, ms: Math.max(0, (e.durationMs ?? 0) - days * DAY_MS) };
};

type Added = { start: IcsTime; length: Duration };
/** The added periods of the event and how long each is. They are not many, and a long one may touch the range from far */
function* addedPeriods(e: IcsEvent): Work<Added[]> {
  const out: Added[] = [];
  for (const period of e.periods ?? []) {
    yield;
    const { start } = period;
    const length = "end" in period ? { days: 0, ms: toInstant(period.end).getTime() - toInstant(start).getTime() } : period.duration;
    if (durationSize(length) > 0) out.push({ start, length });
  }
  return out;
}

const instanceKey = (t: IcsTime, at?: number): string =>
  t.time ? String(at ?? toInstant(t).getTime()) : `${t.y}-${t.mo}-${t.d}`;

/** An event on one of its days. There may be hundreds of thousands: what is the same for all of them stays in `event`.
 *  zone: with a time zone of its own, as a moved one may have */
export type Occurrence = { event: IcsEvent; allDay: boolean; zone?: string; begin: number; end: number };

/** App calendar event: read-only, not linked to Google */
const toEvent = (calendarId: string, account: string, { event: e, allDay, zone, begin, end }: Occurrence, meeting: Meeting | undefined): CalendarEvent => {
  const start = new Date(begin);
  const id = `${e.uid}_${allDay ? `${start.getFullYear()}-${start.getMonth() + 1}-${start.getDate()}` : begin}`;
  return {
    key: `${calendarId}\u0000${id}`,
    id,
    calendarId,
    account,
    free: e.free,
    title: e.summary ?? "",
    start,
    end: new Date(end),
    allDay,
    ...(zone ? { timeZone: zone } : {}),
    ...(e.location ? { location: e.location } : {}),
    ...(e.description ? { description: e.description } : {}),
    ...(meeting ? { meeting } : {}),
    // "repeats" in the card reads the rule from Google — a subscription doesn't have it there
    recurring: false,
    reminders: "default",
    organizerSelf: false,
  };
};

/** The events of the occurrences; the text of a series is searched for a call link once */
export const toEvents = (calendarId: string, account: string, occurrences: Occurrence[]): CalendarEvent[] => {
  const meetings = new Map<IcsEvent, Meeting | undefined>();
  return occurrences.map((occurrence) => {
    const { event } = occurrence;
    if (!meetings.has(event)) meetings.set(event, findMeeting({ location: event.location, description: event.description }));
    return toEvent(calendarId, account, occurrence, meetings.get(event));
  });
};

type RangeEdit = { event: IcsEvent; at: number; shift: number; duration?: Duration };
/** the edits "this and following" of one series, the latest first, and the farthest they move and stretch its events */
type SeriesEdits = { list: RangeEdit[]; back: number; forward: number; longest: number };

const rangeEdit = (event: IcsEvent, original: IcsTime): RangeEdit => {
  const at = toInstant(original).getTime();
  const shift = original.time ? toInstant(event.start).getTime() - at : wallStamp(event.start) - wallStamp(original);
  return { event, at, shift };
};

const seriesEdits = (list: RangeEdit[]): SeriesEdits => {
  list.sort((a, b) => a.at - b.at);
  const edits = { list, back: 0, forward: 0, longest: 0 };
  let duration: Duration | undefined;
  for (const edit of list) {
    if (edit.event.end || edit.event.durationMs !== undefined) duration = durationOf(edit.event);
    edit.duration = duration;
    edits.back = Math.min(edits.back, edit.shift);
    edits.forward = Math.max(edits.forward, edit.shift);
    if (duration) edits.longest = Math.max(edits.longest, durationSize(duration));
  }
  list.reverse();
  return edits;
};

/** Moved occurrences by UID and original time, series by UID and their edits "this and following" */
type Series = { moved: Set<string>; masters: Map<string, IcsEvent>; rangeEdits: Map<IcsEvent, RangeEdit>; edits: Map<string, SeriesEdits> };
function* readSeries(events: IcsEvent[]): Work<Series> {
  const moved = new Set<string>();
  const masters = new Map<string, IcsEvent>();
  const rangeEdits = new Map<IcsEvent, RangeEdit>();
  const lists = new Map<string, RangeEdit[]>();
  for (const e of events) {
    yield;
    const original = e.recurrenceId;
    if (!original) {
      if (!e.cancelled) masters.set(e.uid, e);
      continue;
    }
    moved.add(`${e.uid}\u0000${instanceKey(original)}`);
    if (!e.rangeFuture) continue;
    const edit = rangeEdit(e, original);
    rangeEdits.set(e, edit);
    const list = lists.get(e.uid);
    if (list) list.push(edit);
    else lists.set(e.uid, [edit]);
  }
  const edits = new Map([...lists].map(([uid, list]) => [uid, seriesEdits(list)]));
  return { moved, masters, rangeEdits, edits };
}

/** whether an occurrence is in the range, at least in part */
export const touches = ({ start, end }: DateRange) => {
  const [from, to] = [start.getTime(), end.getTime()];
  return (o: Occurrence): boolean => o.begin < to && (o.end > from || o.begin >= from);
};

type LayOut = {
  steps?: Steps;
  /** which events are laid out; the edits of the others still count */
  isWanted?: (e: IcsEvent) => boolean;
  /** With more occurrences the work stops and gives null, and so it does when the steps run out: fewer days take fewer of
   *  them. Without it there is what there were steps for */
  most?: number;
};

/** The events of the file on their days within the range, the earliest first: recurrences expanded, moved and cancelled ones
 *  accounted for. Pauses often, so that the work can be done in portions */
export function* layOut(
  cal: IcsCalendar, range: DateRange, { steps = { left: FILE_STEPS }, isWanted = () => true, most }: LayOut = {},
): Work<Occurrence[] | null> {
  const { moved, masters, rangeEdits, edits } = yield* readSeries(cal.events);
  const isNear = touches(range);
  const out: Occurrence[] = [];

  function* addSeries(e: IcsEvent): Work<void> {
    const add = (start: IcsTime, length: Duration, begin = toInstant(start)) => {
      const nominalEnd = length.days ? toInstant(addCalendarDays(start, length.days)) : begin;
      const occurrence: Occurrence = {
        event: e, allDay: !start.time, begin: begin.getTime(), end: Math.max(begin.getTime(), nominalEnd.getTime() + length.ms),
        zone: start.zone,
      };
      if (isNear(occurrence)) out.push(occurrence);
    };
    if (e.recurrenceId) {
      const master = masters.get(e.uid);
      const edit = rangeEdits.get(e);
      add(e.start, edit?.duration ?? durationOf(edit && master ? master : e));
      return;
    }
    const duration = durationOf(e);
    const { list, back, forward, longest } = edits.get(e.uid) ?? seriesEdits([]);
    const originalRange = { start: new Date(range.start.getTime() - forward), end: new Date(range.end.getTime() - back) };
    const added = yield* addedPeriods(e);
    const periods = new Map(added.map(({ start, length }) => [instanceKey(start), length]));
    const starts = yield* occurrenceStarts(e, originalRange, Math.max(longest, durationSize(duration)), added.map(({ start }) => start), steps);
    for (const start of starts) {
      yield;
      const original = toInstant(start);
      const at = original.getTime();
      const key = instanceKey(start, at);
      if (moved.has(`${e.uid}\u0000${key}`)) continue;
      const edit = list.at(firstIndex(list.length, (i) => list[i].at <= at));
      if (edit?.event.cancelled) continue;
      const length = edit?.duration ?? periods.get(key) ?? duration;
      if (!edit) {
        add(start, length, original);
      } else if (!start.time) {
        add(addCalendarDays(start, edit.shift / DAY_MS), length);
      } else {
        const begin = new Date(at + edit.shift);
        add(timeAt(edit.event.start, begin), length, begin);
      }
    }
  }
  for (const e of cal.events) {
    yield;
    if (e.cancelled || !isWanted(e)) continue;
    yield* addSeries(e);
    if (most !== undefined && (steps.isOut || out.length > most)) return null;
  }
  return out.sort((a, b) => a.begin - b.begin);
}
