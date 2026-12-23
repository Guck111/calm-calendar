// Choices of the "Reminder" field in the event form. A reminder is minutes before the start, as Google keeps it;
// for an all-day event the start is the midnight its first day begins with.
import { locale, ownWords, t } from "@/shared/i18n";
import { MINUTES_IN_DAY, formatTime } from "./date";

/** Google keeps at most five reminders on an event, each up to four weeks before the start */
export const MAX_REMINDERS = 5;
export const MAX_MINUTES = 28 * MINUTES_IN_DAY;

export const TIMED_PRESETS = [0, 5, 10, 30, 60, MINUTES_IN_DAY];
/** the day before at 9:00 and at 18:00, two days and a week before at 9:00 */
export const ALL_DAY_PRESETS = [900, 360, 2340, 9540];

export const presetsFor = (allDay: boolean): number[] => (allDay ? ALL_DAY_PRESETS : TIMED_PRESETS);

export const UNITS = ["minute", "hour", "day", "week"] as const;
export type Unit = (typeof UNITS)[number];

const UNIT_MINUTES: Record<Unit, number> = { minute: 1, hour: 60, day: MINUTES_IN_DAY, week: 7 * MINUTES_IN_DAY };

const unitFormat = (unit: Unit) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" });

/** "5 minutes", "1 hour": the number and the unit agree in every language */
const span = (amount: number, unit: Unit): string =>
  ownWords ? `${amount} ${ownWords.unit(unit, amount)}` : unitFormat(unit).format(amount);

/** "minutes" for the unit list next to the number. Arabic writes two units as one word that already says "two"
 *  ("دقيقتان"); next to the number field it would say the number twice, so the plural of three stands there */
export const unitName = (unit: Unit, amount: number): string => {
  if (ownWords) return ownWords.unit(unit, amount);
  const parts = unitFormat(unit).formatToParts(amount);
  const saysTwo = !parts.some((p) => p.type === "integer") && new Intl.PluralRules(locale).select(amount) === "two";
  return (saysTwo ? unitFormat(unit).formatToParts(3) : parts).find((p) => p.type === "unit")?.value ?? unit;
};

const whole = (n: number, max: number): number => Math.min(max, Math.max(0, Math.round(n) || 0));

/** The largest unit that gives a whole number: "90 minutes", not "1.5 hours".
 *  preferred — the unit chosen in the form: kept while the minutes are whole in it */
export const splitTimed = (minutes: number, preferred?: Unit): { amount: number; unit: Unit } => {
  const fits = (u: Unit) => minutes % UNIT_MINUTES[u] === 0;
  const unit = preferred && fits(preferred) ? preferred : ([...UNITS].reverse().find((u) => minutes > 0 && fits(u)) ?? "minute");
  return { amount: minutes / UNIT_MINUTES[unit], unit };
};

export const joinTimed = (amount: number, unit: Unit): number => whole(amount * UNIT_MINUTES[unit], MAX_MINUTES);

const pad = (n: number): string => String(n).padStart(2, "0");

/** Days before the event and the clock time of that day. Zero days is the day of the event itself:
 *  the Google website can set it, the API can't */
export const splitAllDay = (minutes: number): { days: number; time: string } => {
  const days = Math.max(0, Math.ceil(minutes / MINUTES_IN_DAY));
  const clock = Math.min(MINUTES_IN_DAY - 1, days * MINUTES_IN_DAY - minutes);
  return { days, time: `${pad(Math.floor(clock / 60))}:${pad(clock % 60)}` };
};

export const joinAllDay = (days: number, time: string): number => {
  const [h, m] = time.split(":").map(Number);
  const clock = (h || 0) * 60 + (m || 0);
  return Math.max(1, whole(days, 28)) * MINUTES_IN_DAY - clock;
};

export const describeReminder = (minutes: number, allDay: boolean): string => {
  if (allDay) {
    const { days, time } = splitAllDay(minutes);
    const [h, m] = time.split(":").map(Number);
    const at = formatTime(new Date(2000, 0, 1, h, m));
    return days ? t.remind.beforeAt(span(days, "day"), at) : t.remind.sameDayAt(at);
  }
  if (minutes <= 0) return t.remind.atStart;
  const { amount, unit } = splitTimed(minutes);
  return t.remind.before(span(amount, unit));
};

/** in the order people add a second reminder: the common ones first */
const ADD_ORDER = [10, 30, 60, MINUTES_IN_DAY, 5, 0];
/** one more than the usual times, three days before at 9:00: a fifth reminder is then not a copy of the first */
const ALL_DAY_ADD_ORDER = [...ALL_DAY_PRESETS, 3 * MINUTES_IN_DAY - 540];

export const nextReminder = (list: number[], allDay: boolean): number => {
  const order = allDay ? ALL_DAY_ADD_ORDER : ADD_ORDER;
  return order.find((m) => !list.includes(m)) ?? order[0];
};
