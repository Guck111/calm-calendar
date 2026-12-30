import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { searchEvents, sortByRelevance, type Found } from "@/shared/api/calendar";
import { firstFailure, pauseOf, toAppError } from "@/shared/api/bridge";
import { isGone, type Gone } from "@/shared/api/changes";
import { oneCopyPerMeeting } from "@/shared/api/load";
import { sameCalendar } from "@/shared/api/ref";
import { placed } from "@/shared/api/written";
import { t } from "@/shared/i18n";
import type { AppError, Calendar, CalendarEvent } from "@/shared/api/types";
import { $visibleCalendars } from "./calendars";
import { signOutFx } from "./auth";
import { eventsChanged } from "./events";
import { $deletions, withoutDeleted } from "./deletions";
import { languageChanged } from "./locale";

const MIN_LENGTH = 2;
const MAX_RESULTS = 40;

export const queryChanged = createEvent<string>();
export const searchClosed = createEvent();
/** move focus to the search input (from the command menu) */
export const searchFocusRequested = createEvent();
/** called from the search input after a pause in typing */
export const searchRequested = createEvent();

let lastId = 0;

/** by calendar; undefined: it did not answer */
type Answered = Record<string, Found | undefined>;
// Stryker disable next-line UpdateOperator: an id only has to be another one than before
const next = (query: string, calendars: Calendar[], answered?: Answered) => ({ query: query.trim(), calendars, id: ++lastId, answered });

const withoutGone = (events: CalendarEvent[], gone: Gone[]) =>
  events.filter((e) => !gone.some((g) => isGone(g, (id) => sameCalendar(id, e.calendarId), placed(e))));
const endOf = (answers: Found[]): number => Math.min(...answers.map((a) => a.completeBefore?.getTime() ?? Infinity));
/** gone: left out before the copies of a meeting become one, so a living copy takes the place of the deleted one */
const merged = (answers: Found[], calendars: Calendar[], gone: Gone[] = []): CalendarEvent[] => {
  const end = endOf(answers);
  const events = answers.flatMap((a) => a.events.filter((e) => e.start.getTime() < end));
  return sortByRelevance(oneCopyPerMeeting(withoutGone(events, gone), calendars), new Date());
};

export const searchFx = createEffect<
  /** answered: what the calendars that need not be asked again have given for the same text */
  { query: string; calendars: Calendar[]; id: number; answered?: Answered },
  /** failed: names of calendars that didn't answer, the results may be incomplete; retryIn: they only wait for the end of a
   *  pause, in ms; cut: too many matches, later ones are left out */
  { id: number; results: CalendarEvent[]; failed: string[]; retryIn?: number; cut: boolean; answered?: Answered },
  AppError
>(async ({ query, calendars, id, answered = {} }) => {
  const now = new Date();
  const settled = await Promise.allSettled(calendars.map(async (c) => answered[c.id] ?? searchEvents(c.id, query, now)));
  const errors = settled.flatMap((r) => (r.status === "rejected" ? [toAppError(r.reason)] : []));
  // nothing answered (offline, sign-in expired): that's an error, not "nothing found"
  if (errors.length && errors.length === settled.length) throw firstFailure(errors);
  const answers = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const failed = calendars.filter((_, i) => settled[i].status === "rejected").map((c) => c.name);
  const byCalendar = Object.fromEntries(calendars.map((c, i) => [c.id, (settled[i] as Partial<PromiseFulfilledResult<Found>>).value]));
  return { id, results: merged(answers, calendars), failed, retryIn: pauseOf(errors), answered: byCalendar, cut: endOf(answers) < Infinity };
});

// an answer on its way at a sign-out may have events of the account gone
signOutFx.done.watch(() => void lastId++);

export const $query = createStore("")
  .on(queryChanged, (_, q) => q)
  .reset([searchClosed, signOutFx.done]);

/** Results of the latest search together with the text they were found for;
 *  problem — the search failed, or some calendars didn't answer; answered: for the same search after a pause */
const $found = createStore<{ query: string; results: CalendarEvent[]; problem: string | null; answered?: Answered; calendars?: Calendar[] } | null>(null)
  .on(searchFx.done, (state, { params, result }) =>
    result.id === lastId
      ? {
          query: params.query,
          results: result.results,
          problem:
            [result.failed.length ? t.search.partial(result.failed.join(", ")) : null, result.cut ? t.search.cut : null]
              .filter(Boolean)
              .join(" · ") || null,
          answered: result.answered,
          calendars: params.calendars,
        }
      : state,
  )
  .on(searchFx.fail, (state, { params, error }) =>
    params.id === lastId ? { query: params.query, results: [], problem: t.search.failed(error.message) } : state,
  )
  .reset([searchClosed, signOutFx.done, languageChanged]);

const $current = combine($found, $query, (found, query) =>
  found && query.trim().length >= MIN_LENGTH && found.query === query.trim() ? found : null,
);

/** what Google has deleted since the text was typed: the calendar hides it no more, but what was found may still have it */
const $gone = createStore<Gone[]>([])
  .on(eventsChanged, (gone, { goes }) => [...gone, ...goes])
  .reset([$query.map((query) => query.trim()).updates, signOutFx.done]);

/** Results only for the text in the input now. While the next search waits for a pause in typing, the previous
 *  results are not shown under the new text, so Enter can't open an event from them. What is deleted
 *  is not shown either, and takes no place among the 40 */
export const $results = combine($current, $deletions, $gone, (found, deletions, gone) => {
  if (!found) return null;
  const { results, answered, calendars } = found;
  const left = answered && calendars ? merged(calendars.flatMap((c) => answered[c.id] ?? []), calendars, gone) : withoutGone(results, gone);
  return withoutDeleted(left, deletions).slice(0, MAX_RESULTS);
});

/** why the results may be missing or incomplete; null — the search went through */
export const $searchProblem = $current.map((found) => found?.problem ?? null);

// the found holidays and the text of a problem were in the old language
sample({ clock: languageChanged, fn: () => undefined, target: searchRequested });

export const $searching = searchFx.pending;

sample({
  clock: searchRequested,
  source: { query: $query, calendars: $visibleCalendars },
  filter: ({ query }) => query.trim().length >= MIN_LENGTH,
  fn: ({ query, calendars }) => next(query, calendars),
  target: searchFx,
});

const pauseEndsFx = createEffect<{ ms: number; id: number }, void>(({ ms }) => new Promise((done) => setTimeout(done, ms)));
/** a search Google held back for too many requests goes again after the wait to the calendars that did not answer, unless
 *  another one came meanwhile */
const heldBack = merge([
  searchFx.done.map(({ params, result }) => ({ id: params.id, ms: result.retryIn })),
  searchFx.fail.map(({ params, error }) => ({ id: params.id, ms: error.retryIn })),
]).filterMap(({ id, ms }) => (ms === undefined ? undefined : { id, ms }));
sample({ clock: heldBack, target: pauseEndsFx });
sample({
  clock: pauseEndsFx.done,
  source: { found: $current, calendars: $visibleCalendars },
  filter: ({ found }, { params }) => found !== null && params.id === lastId,
  fn: ({ found, calendars }) => {
    const { query, answered } = found as NonNullable<typeof found>;
    return next(query, calendars, answered);
  },
  target: searchFx,
});
