// Reads a calendar in iCalendar format (.ics, RFC 5545). Needed for link subscriptions: Rust downloads them, and this
// code puts the events into the calendar.
import { append, listPeriods, listTimes, parseLine, unescapeText, unfold } from "./lines";
import { durationParts, durationSize, type IcsTime, parseTime, type Period } from "./time";
import { readZones } from "./zones";

export type IcsEvent = {
  uid: string;
  summary?: string;
  description?: string;
  location?: string;
  start: IcsTime;
  end?: IcsTime;
  /** DURATION in nominal milliseconds. */
  durationMs?: number;
  /** Days from DURATION that are added by the calendar. */
  durationDays?: number;
  rrule?: string;
  exdates: IcsTime[];
  rdates: IcsTime[];
  periods?: Period[];
  /** for a moved occurrence — the original time of the occurrence */
  recurrenceId?: IcsTime;
  rangeFuture?: boolean;
  cancelled: boolean;
  /** TRANSP:TRANSPARENT — time is not busy */
  free: boolean;
};

export type IcsCalendar = { name?: string; events: IcsEvent[] };

/** real identifiers are ten times shorter; it is repeated in every occurrence */
const MAX_UID = 1000;
const UID_PART = 490;
/** two long ones that begin alike differ in the end or in the length */
const boundUid = (uid: string): string => (uid.length <= MAX_UID ? uid : `${uid.slice(0, UID_PART)}…${uid.length}…${uid.slice(-UID_PART)}`);

export const parseIcs = (text: string): IcsCalendar => {
  const events: IcsEvent[] = [];
  const lines = unfold(text).flatMap((raw) => parseLine(raw) ?? []);
  const zones = readZones(lines);
  let name: string | undefined;
  let current: (Partial<IcsEvent> & Pick<IcsEvent, "exdates" | "rdates">) | null = null;
  // nested event blocks (VALARM) are skipped
  let nested = 0;
  for (const line of lines) {
    if (line.name === "BEGIN") {
      // Stryker disable next-line ArrayDeclaration: a text is no time: it is the same moment as no occurrence and is not in any range
      if (line.value.toUpperCase() === "VEVENT" && !current) current = { exdates: [], rdates: [], cancelled: false, free: false };
      else if (current) nested++;
      continue;
    }
    if (line.name === "END") {
      if (current && nested) nested--;
      else if (current && line.value.toUpperCase() === "VEVENT") {
        if (current.uid !== undefined && current.start) events.push(current as IcsEvent);
        current = null;
      }
      continue;
    }
    if (!current) {
      if (line.name === "X-WR-CALNAME" && line.value.trim()) name = unescapeText(line.value.trim());
      continue;
    }
    if (nested) continue;
    switch (line.name) {
      case "UID":
        current.uid = boundUid(line.value.trim());
        break;
      case "SUMMARY":
        current.summary = unescapeText(line.value).trim();
        break;
      case "DESCRIPTION":
        current.description = unescapeText(line.value).trim();
        break;
      case "LOCATION":
        current.location = unescapeText(line.value).trim();
        break;
      case "DTSTART":
        current.start = parseTime(line.value, line.params, zones) ?? undefined;
        break;
      case "DTEND":
        current.end = parseTime(line.value, line.params, zones) ?? undefined;
        break;
      case "DURATION": {
        const duration = durationParts(line.value);
        current.durationMs = duration ? durationSize(duration) : undefined;
        current.durationDays = duration?.days || undefined;
        break;
      }
      case "RRULE":
        current.rrule = line.value.trim();
        break;
      case "EXDATE":
        append(current.exdates, listTimes(line, zones));
        break;
      case "RDATE":
        if (line.params.VALUE === "PERIOD") append((current.periods ??= []), listPeriods(line, zones));
        else append(current.rdates, listTimes(line, zones));
        break;
      case "RECURRENCE-ID":
        current.recurrenceId = parseTime(line.value, line.params, zones) ?? undefined;
        if (line.params.RANGE?.toUpperCase() === "THISANDFUTURE") current.rangeFuture = true;
        break;
      case "STATUS":
        current.cancelled = line.value.trim().toUpperCase() === "CANCELLED";
        break;
      case "TRANSP":
        current.free = line.value.trim().toUpperCase() === "TRANSPARENT";
        break;
    }
  }
  // an event without UID is still shown: the id is made up from the start and title
  for (const e of events) if (!e.uid) e.uid = `${e.summary ?? ""}@${e.start.y}${e.start.mo}${e.start.d}`;
  return { name, events };
};
