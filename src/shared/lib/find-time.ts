// Finding a time for a meeting by when its guests are busy.
import { addCalendarDays, startOfDay } from "./date";
import { isWeekend, type FreeOptions, type Slot } from "./free";

/** busy time of one person; "unknown" — Google does not tell (another organization, a hidden calendar) */
export type Busy = Slot[] | "unknown";

export type GuestState = { kind: "free" } | { kind: "busy"; slot: Slot } | { kind: "unknown" };

/** how many days ahead a time is looked for, counting the day of the event */
export const SEARCH_DAYS = 7;
const PER_DAY = 3;
const TOTAL = 6;
/** suggested times start on the hour or the half hour */
const STEP_MS = 30 * 60_000;

const overlaps = (s: Slot, start: Date, end: Date): boolean => s.start < end && s.end > start;

/** Whether the person is busy during the event. Time that only touches the event does not count */
export const guestState = (busy: Busy, start: Date, end: Date): GuestState => {
  if (busy === "unknown") return { kind: "unknown" };
  const slot = busy.find((s) => overlaps(s, start, end));
  return slot ? { kind: "busy", slot } : { kind: "free" };
};

/** Busy time without the given stretch. The event being edited is already in everybody's calendar:
 *  its old time must not look taken */
export const withoutSlot = <B extends Busy>(busy: B, cut: Slot | null): B => {
  if (busy === "unknown" || !cut) return busy;
  return busy.flatMap((s): Slot[] => {
    if (!overlaps(s, cut.start, cut.end)) return [s];
    return [
      ...(s.start < cut.start ? [{ start: s.start, end: cut.start }] : []),
      ...(s.end > cut.end ? [{ start: cut.end, end: s.end }] : []),
    ];
  }) as B;
};

/** Times when nobody is busy: in working hours (and on weekends only if they are on in "Free time"), from the day
 *  of the event but not before now, for a week. A few per day, the earliest first */
export const commonSlots = (busy: Slot[][], from: Date, durationMin: number, o: FreeOptions, now: Date): Slot[] => {
  const blocks = busy
    .flat()
    .map((s) => ({ start: s.start.getTime(), end: s.end.getTime() }))
    .sort((a, b) => a.start - b.start);
  const duration = durationMin * 60_000;
  const first = startOfDay(from) > startOfDay(now) ? startOfDay(from) : startOfDay(now);
  const earliest = Math.ceil(now.getTime() / STEP_MS) * STEP_MS;
  const found: Slot[] = [];

  for (let i = 0; i < SEARCH_DAYS && found.length < TOTAL; i++) {
    const day = addCalendarDays(first, i);
    if (!o.weekends && isWeekend(day)) continue;
    // the clock of the day, so the hours stay put when the clocks change
    const at = (minutes: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes).getTime();
    const to = at(o.to);
    let cursor = Math.max(at(o.from), earliest);
    let today = 0;
    const offer = (gapEnd: number) => {
      let start = Math.ceil(cursor / STEP_MS) * STEP_MS;
      while (start + duration <= gapEnd && today < PER_DAY && found.length < TOTAL) {
        found.push({ start: new Date(start), end: new Date(start + duration) });
        today++;
        start += STEP_MS;
      }
    };
    for (const b of blocks) {
      if (b.end <= cursor) continue;
      if (b.start >= to) break;
      offer(Math.min(b.start, to));
      cursor = Math.max(cursor, b.end);
    }
    if (cursor < to) offer(to);
  }
  return found;
};
