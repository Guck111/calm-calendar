// The events of a parsed .ics file on the needed days: recurrences expanded, with EXDATE, RDATE and moved occurrences
// (RECURRENCE-ID).
import type { CalendarEvent } from "@/shared/api/types";
import type { DateRange } from "@/shared/lib/date";
import { findMeeting } from "@/shared/lib/meeting";
import type { IcsCalendar, IcsEvent } from "./parse";
import { parseRule, ruleStarts } from "./rule";
import { addCalendarDays, DAY_MS, dayNumber, type Duration, durationSize, type IcsTime, sameMoment, timeAt, toInstant, wallStamp } from "./time";

/** the maximum number of occurrences we expand for one event */
const MAX_OCCURRENCES = 5000;

/** Occurrence starts of the event that may touch the range (with a margin for the duration) */
const occurrenceStarts = (e: IcsEvent, range: DateRange, durationMs: number): IcsTime[] => {
  const first = e.start;
  const rule = e.rrule ? parseRule(e.rrule) : null;
  const out: IcsTime[] = [first];
  if (rule) {
    const lastDay = Math.floor(range.end.getTime() / DAY_MS) + 2;
    const earliest = Math.floor((range.start.getTime() - Math.max(durationMs, 0)) / DAY_MS) - 2;
    // Old occurrences count toward COUNT, but not toward the limit of returned dates.
    let remaining = MAX_OCCURRENCES - Number(dayNumber(first.y, first.mo, first.d) >= earliest);
    for (const time of ruleStarts(first, rule, earliest, lastDay)) {
      out.push(time);
      if (--remaining === 0) break;
    }
  }
  for (const r of [...e.rdates, ...(e.periods ?? []).map(({ start }) => start)]) {
    if (!out.some((o) => sameMoment(o, r))) out.push(r);
  }
  return out.filter((t) => !e.exdates.some((x) => sameMoment(x, t)));
};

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

const instanceKey = (t: IcsTime, at?: number): string =>
  t.time ? String(at ?? toInstant(t).getTime()) : `${t.y}-${t.mo}-${t.d}`;

/** App calendar event: read-only, not linked to Google */
const toEvent = (
  calendarId: string, account: string, e: IcsEvent, start: IcsTime, duration: Duration,
  begin = toInstant(start),
): CalendarEvent => {
  const nominalEnd = duration.days ? toInstant(addCalendarDays(start, duration.days)) : begin;
  const end = new Date(Math.max(begin.getTime(), nominalEnd.getTime() + duration.ms));
  const id = `${e.uid}_${instanceKey(start, begin.getTime())}`;
  const meeting = findMeeting({ location: e.location, description: e.description });
  return {
    key: `${calendarId}\u0000${id}`,
    id,
    calendarId,
    account,
    free: e.free,
    title: e.summary ?? "",
    start: begin,
    end,
    allDay: !start.time,
    ...(start.time && start.zone ? { timeZone: start.zone } : {}),
    ...(e.location ? { location: e.location } : {}),
    ...(e.description ? { description: e.description } : {}),
    ...(meeting ? { meeting } : {}),
    // "repeats" in the card reads the rule from Google — a subscription doesn't have it there
    recurring: false,
    reminders: "default",
    organizerSelf: false,
  };
};

type RangeEdit = { event: IcsEvent; at: number; shift: number; duration?: Duration };

/** Calendar events from the file that touch the range: recurrences expanded, moved and cancelled ones accounted for */
export const expandIcs = (
  cal: IcsCalendar,
  range: DateRange,
  calendarId: string,
  account: string,
): CalendarEvent[] => {
  // moved occurrences by UID and original time
  const moved = new Map<string, IcsEvent>();
  const ranged = new Map<string, RangeEdit[]>();
  const masters = new Map<string, IcsEvent>();
  for (const e of cal.events) {
    const original = e.recurrenceId;
    if (!original) {
      if (!e.cancelled) masters.set(e.uid, e);
      continue;
    }
    moved.set(`${e.uid}\u0000${instanceKey(original)}`, e);
    if (!e.rangeFuture) continue;
    const at = toInstant(original).getTime();
    const shift = original.time ? toInstant(e.start).getTime() - at
      : wallStamp(e.start) - wallStamp(original);
    const edit = { event: e, at, shift };
    const list = ranged.get(e.uid);
    if (list) list.push(edit);
    else ranged.set(e.uid, [edit]);
  }
  for (const edits of ranged.values()) {
    edits.sort((a, b) => a.at - b.at);
    let duration: Duration | undefined;
    for (const edit of edits) {
      if (edit.event.end || edit.event.durationMs !== undefined) duration = durationOf(edit.event);
      edit.duration = duration;
    }
    edits.reverse();
  }

  const out: CalendarEvent[] = [];
  const add = (e: IcsEvent, start: IcsTime, duration = durationOf(e), begin?: Date) => {
    const event = toEvent(calendarId, account, e, start, duration, begin);
    if (event.start < range.end && (event.end > range.start || event.start >= range.start)) out.push(event);
  };
  for (const e of cal.events) {
    if (e.cancelled) continue;
    const edits = ranged.get(e.uid) ?? [];
    if (e.recurrenceId) {
      const edit = edits.find(({ event }) => event === e);
      const master = masters.get(e.uid);
      add(e, e.start, edit ? edit.duration ?? (master && durationOf(master)) : undefined);
      continue;
    }

    const duration = durationOf(e);
    const periods = new Map(e.periods?.map((period) => [instanceKey(period.start), period.duration]));
    const displacements = edits.map(({ shift }) => shift);
    const originalRange = {
      start: new Date(range.start.getTime() - Math.max(0, ...displacements)),
      end: new Date(range.end.getTime() - Math.min(0, ...displacements)),
    };
    const maxDuration = edits.reduce((max, edit) =>
      edit.duration ? Math.max(max, durationSize(edit.duration)) : max, durationSize(duration));
    for (const start of occurrenceStarts(e, originalRange, maxDuration)) {
      const original = toInstant(start);
      const at = original.getTime();
      const key = instanceKey(start, at);
      if (moved.has(`${e.uid}\u0000${key}`)) continue;
      const edit = edits.find((entry) => entry.at <= at);
      if (edit?.event.cancelled) continue;
      const length = edit?.duration ?? periods.get(key) ?? duration;
      if (!edit) {
        add(e, start, length, original);
      } else if (!start.time) {
        add(e, addCalendarDays(start, edit.shift / DAY_MS), length);
      } else {
        const begin = new Date(at + edit.shift);
        add(e, timeAt(edit.event.start, begin), length, begin);
      }
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
};
