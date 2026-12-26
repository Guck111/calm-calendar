// Dates, times, durations and time zone names of an .ics file, and counting in calendar days.
import { WallClockDate } from "@/shared/lib/date";
import { fromZonedParts, isTimeZone, wallClock } from "@/shared/lib/tz";

export type CustomZone = {
  offsetAt: (instant: number) => number;
  fromWall: (wall: number) => number;
};

export type Duration = { days: number; ms: number };
/** with an end the length is told only by the clock: the time zone of the computer may change after the file was read */
export type Period = { start: IcsTime } & ({ end: IcsTime } | { duration: Duration });

/** time from the file as written: date, wall clock time, UTC or time zone */
export type IcsTime = {
  y: number;
  mo: number;
  d: number;
  /** none — a date without time (all-day event) */
  time?: { h: number; mi: number; s: number };
  /** time with a trailing Z */
  utc?: boolean;
  /** IANA time zone; none and not utc — "floating" time, by the computer clock */
  zone?: string;
  customZone?: CustomZone;
};

/** Windows time zones that Outlook signs files with → IANA */
const WINDOWS_ZONES: Record<string, string> = {
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "Romance Standard Time": "Europe/Paris",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest",
  "Russian Standard Time": "Europe/Moscow",
  "Belarus Standard Time": "Europe/Minsk",
  "Turkey Standard Time": "Europe/Istanbul",
  "Israel Standard Time": "Asia/Jerusalem",
  "Arabian Standard Time": "Asia/Dubai",
  "Arab Standard Time": "Asia/Riyadh",
  "Egypt Standard Time": "Africa/Cairo",
  "South Africa Standard Time": "Africa/Johannesburg",
  "India Standard Time": "Asia/Kolkata",
  "Bangladesh Standard Time": "Asia/Dhaka",
  "SE Asia Standard Time": "Asia/Bangkok",
  "China Standard Time": "Asia/Shanghai",
  "Singapore Standard Time": "Asia/Singapore",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "New Zealand Standard Time": "Pacific/Auckland",
  "Eastern Standard Time": "America/New_York",
  "Central Standard Time": "America/Chicago",
  "Mountain Standard Time": "America/Denver",
  "US Mountain Standard Time": "America/Phoenix",
  "Pacific Standard Time": "America/Los_Angeles",
  "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Atlantic Standard Time": "America/Halifax",
  "E. South America Standard Time": "America/Sao_Paulo",
  "Argentina Standard Time": "America/Argentina/Buenos_Aires",
  "Central Standard Time (Mexico)": "America/Mexico_City",
};

/** TZID from the file → IANA time zone; «/Europe/Berlin» and «/mozilla.org/…/Europe/Berlin» are recognized too */
export const zoneOf = (tzid: string | undefined): string | undefined => {
  if (!tzid) return undefined;
  const name = tzid.trim();
  if (isTimeZone(name)) return name;
  if (Object.hasOwn(WINDOWS_ZONES, name)) return WINDOWS_ZONES[name];
  // every run of letters is tried once: a long name of a hostile file takes no longer than its length
  const tail = /(?<![A-Za-z])[A-Za-z]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?$/.exec(name)?.[0];
  return tail && isTimeZone(tail) ? tail : undefined;
};

/** «20261111», «20261111T090000», «20261111T090000Z» */
export const parseTime = (
  value: string,
  params: Record<string, string> = {},
  zones?: ReadonlyMap<string, CustomZone>,
): IcsTime | null => {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  const base = { y: Number(y), mo: Number(mo), d: Number(d) };
  // «20260230» is not a date: Date would quietly turn it into March 2
  if (base.mo < 1 || base.mo > 12 || base.d < 1 || base.d > new Date(Date.UTC(base.y, base.mo, 0)).getUTCDate()) return null;
  if (h === undefined || params.VALUE === "DATE") return base;
  const time = { h: Number(h), mi: Number(mi), s: Number(s ?? 0) };
  // a leap second (60) is allowed by RFC 5545
  if (time.h > 23 || time.mi > 59 || time.s > 60) return null;
  if (z) return { ...base, time, utc: true };
  const zone = zoneOf(params.TZID);
  if (zone) return { ...base, time, zone };
  const customZone = zones?.get(params.TZID?.trim());
  return customZone ? { ...base, time, customZone } : { ...base, time };
};

/** a thousand years */
const MAX_LENGTH = 1000 * 365 * 86_400_000;

export const durationParts = (value: string): Duration | null => {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m || value.trim() === "P" || value.trim().endsWith("T")) return null;
  const [, sign, w, d, h, mi, s] = m;
  const days = Number(w ?? 0) * 7 + Number(d ?? 0);
  const ms = ((Number(h ?? 0) * 60 + Number(mi ?? 0)) * 60 + Number(s ?? 0)) * 1000;
  // no date has an end that far, and with it the event would have none
  if (days * DAY_MS + ms > MAX_LENGTH) return null;
  return sign === "-" ? { days: -days, ms: -ms } : { days, ms };
};

export const durationSize = (duration: Duration): number => duration.days * DAY_MS + duration.ms;

/** Nominal number of milliseconds, not tied to a date or time zone. */
export const parseDuration = (value: string): number | null => {
  const duration = durationParts(value);
  return duration ? durationSize(duration) : null;
};

export const wallStamp = (t: IcsTime): number =>
  Date.UTC(t.y, t.mo - 1, t.d, t.time?.h ?? 0, t.time?.mi ?? 0, t.time?.s ?? 0);

/** instant: a date without time is local midnight, floating time uses the computer clock */
export const toInstant = (t: IcsTime): Date => {
  if (!t.time) return new Date(t.y, t.mo - 1, t.d);
  if (t.utc) return new Date(wallStamp(t));
  if (t.zone) return fromZonedParts(t.y, t.mo, t.d, t.time.h, t.time.mi, t.time.s, t.zone);
  if (t.customZone) return new Date(t.customZone.fromWall(wallStamp(t)));
  return new Date(t.y, t.mo - 1, t.d, t.time.h, t.time.mi, t.time.s);
};

// calendar days are counted in UTC: that way the switch to summer time doesn't shift dates
export const DAY_MS = 86_400_000;
export const dayNumber = (y: number, mo: number, d: number) => Math.round(Date.UTC(y, mo - 1, d) / DAY_MS);
export const fromDayNumber = (n: number) => {
  const dt = new Date(n * DAY_MS);
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd: dt.getUTCDay() };
};
export const daysInMonth = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();
export const daysInYear = (y: number) => dayNumber(y + 1, 1, 1) - dayNumber(y, 1, 1);

export const timeAt = (basis: IcsTime, date: Date): IcsTime => {
  const clock = basis.utc ? new WallClockDate(date.getTime())
    : basis.zone ? wallClock(date, basis.zone)
    : basis.customZone ? new WallClockDate(date.getTime() + basis.customZone.offsetAt(date.getTime()))
    : date;
  return {
    ...basis,
    y: clock.getFullYear(), mo: clock.getMonth() + 1, d: clock.getDate(),
    time: { h: clock.getHours(), mi: clock.getMinutes(), s: clock.getSeconds() },
  };
};

export const onDay = (time: IcsTime, day: number): IcsTime => {
  const { y, mo, d } = fromDayNumber(day);
  return { ...time, y, mo, d };
};

export const addCalendarDays = (time: IcsTime, days: number): IcsTime =>
  onDay(time, dayNumber(time.y, time.mo, time.d) + days);
