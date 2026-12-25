// The events of one subscription, laid out on their days ahead of time: for a year back and a year ahead. Turning the weeks
// takes what is ready, and the laid out days move on as the asked ones come near their edge.
import { addDays, localTimeZone, type DateRange } from "@/shared/lib/date";
import { layOut, type Occurrence, touches } from "@/shared/lib/ics/expand";
import type { IcsCalendar, IcsEvent } from "@/shared/lib/ics/parse";
import { inPortions, nextTask } from "@/shared/lib/slices";

/** Days laid out on each side of the asked ones; with more events than the memory has room for, fewer of them. With too many
 *  even so nothing is laid out ahead */
const REACHES = [365, 30];
const MOST_OCCURRENCES = 200_000;
/** the next days are laid out while there is still this part of the reach before the edge */
const EDGE = 1 / 8;

/** zone: of the computer; the days of all-day events and times without a zone go by it */
type Ready = { range: DateRange; zone: string; occurrences: Occurrence[] };
/** a stretch of days: what is ready, and whether something is being laid out to replace it */
type Stretch = { ready?: Ready; isBusy?: boolean };

const covers = (outer: DateRange, inner: DateRange): boolean => outer.start <= inner.start && outer.end >= inner.end;
const around = ({ start, end }: DateRange, days: number): DateRange => ({ start: addDays(start, -days), end: addDays(end, days) });

/** isWanted: false once the subscription is removed or its file is replaced */
export const feedLayout = (cal: IcsCalendar, isWanted: () => boolean, most = MOST_OCCURRENCES) => {
  let reaches = REACHES;
  // the reminders ask for the days around now while the screen may be years away: each has its own stretch
  const [home, away]: Stretch[] = [{}, {}];

  const readyFor = (asked: DateRange): Ready | undefined =>
    [home.ready, away.ready].find((days) => days?.zone === localTimeZone() && covers(days.range, asked));

  /** Lays out the days around the asked ones, unless they are ready. An error is told to the one who asks for the days */
  const prepare = async (asked: DateRange): Promise<void> => {
    while (reaches.length) {
      const [reach] = reaches;
      const further = around(asked, Math.floor(reach * EDGE));
      const now = new Date();
      const nearNow = around({ start: now, end: now }, reach);
      const [stretch, range] = covers(nearNow, further) ? [home, nearNow] : [away, around(asked, reach)];
      if (stretch.isBusy || readyFor(further)) return;
      stretch.isBusy = true;
      const zone = localTimeZone();
      const occurrences = await inPortions(layOut(cal, range, { most }), isWanted).finally(() => (stretch.isBusy = false));
      if (occurrences) stretch.ready = { range, zone, occurrences };
      if (occurrences !== null) return;
      reaches = reaches.filter((shorter) => shorter < reach);
    }
  };

  /** undefined: the file is not wanted any more */
  const occurrencesIn = async (asked: DateRange): Promise<Occurrence[] | undefined> => {
    if (!isWanted()) return undefined;
    const ready = readyFor(asked);
    // the asked days alone are there much sooner than the year around them
    const found = ready ? ready.occurrences.filter(touches(asked)) : await inPortions(layOut(cal, asked), isWanted);
    void nextTask().then(() => prepare(asked)).catch(() => {});
    return found ?? undefined;
  };

  /** The events that match, on their days: only these are laid out, whatever their number */
  const search = async (range: DateRange, matches: (e: IcsEvent) => boolean): Promise<Occurrence[] | undefined> =>
    isWanted() ? ((await inPortions(layOut(cal, range, { isWanted: matches }), isWanted)) ?? undefined) : undefined;

  return { occurrencesIn, search };
};
export type FeedLayout = ReturnType<typeof feedLayout>;
