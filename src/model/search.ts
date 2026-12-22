import { combine, createEffect, createEvent, createStore, merge, sample } from "effector";
import { searchEvents, sortByRelevance } from "../shared/api/calendar";
import { firstFailure, pauseOf, toAppError } from "../shared/api/bridge";
import { oneCopyPerMeeting } from "../shared/api/load";
import { t } from "../shared/i18n";
import type { AppError, Calendar, CalendarEvent } from "../shared/api/types";
import { $visibleCalendars } from "./calendars";
import { signOutFx } from "./auth";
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

export const searchFx = createEffect<
  { query: string; calendars: Calendar[]; id: number },
  /** failed: names of calendars that didn't answer, the results may be incomplete; retryIn: they only wait for the end of a
   *  pause, in ms; cut: too many matches, later ones are left out */
  { id: number; results: CalendarEvent[]; failed: string[]; retryIn?: number; cut: boolean },
  AppError
>(async ({ query, calendars, id }) => {
  const now = new Date();
  const settled = await Promise.allSettled(calendars.map((c) => searchEvents(c.id, query, now)));
  const errors = settled.flatMap((r) => (r.status === "rejected" ? [toAppError(r.reason)] : []));
  // nothing answered (offline, sign-in expired): that's an error, not "nothing found"
  if (errors.length && errors.length === settled.length) throw firstFailure(errors);
  const answers = settled.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  const completeBefore = Math.min(...answers.map((a) => a.completeBefore?.getTime() ?? Infinity));
  const found = oneCopyPerMeeting(
    answers.flatMap((a) => a.events.filter((e) => e.start.getTime() < completeBefore)),
    calendars,
  );
  const failed = calendars.filter((_, i) => settled[i].status === "rejected").map((c) => c.name);
  return { id, results: sortByRelevance(found, now).slice(0, MAX_RESULTS), failed, retryIn: pauseOf(errors), cut: completeBefore < Infinity };
});

export const $query = createStore("")
  .on(queryChanged, (_, q) => q)
  .reset([searchClosed, signOutFx.done]);

/** Results of the latest search together with the text they were found for;
 *  problem — the search failed, or some calendars didn't answer */
const $found = createStore<{ query: string; results: CalendarEvent[]; problem: string | null } | null>(null)
  .on(searchFx.done, (state, { params, result }) =>
    result.id === lastId
      ? {
          query: params.query,
          results: result.results,
          problem:
            [result.failed.length ? t.search.partial(result.failed.join(", ")) : null, result.cut ? t.search.cut : null]
              .filter(Boolean)
              .join(" · ") || null,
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

/** the text in the input is the one searched for last */
const $searched = $current.map((found) => found !== null);

/** Results only for the text in the input now. While the next search waits for a pause in typing, the previous
 *  results are not shown under the new text, so Enter can't open an event from them */
export const $results = $current.map((found) => found?.results ?? null);

/** why the results may be missing or incomplete; null — the search went through */
export const $searchProblem = $current.map((found) => found?.problem ?? null);

// the found holidays and the text of a problem were in the old language
sample({ clock: languageChanged, fn: () => undefined, target: searchRequested });

export const $searching = searchFx.pending;

sample({
  clock: searchRequested,
  source: { query: $query, calendars: $visibleCalendars },
  filter: ({ query }) => query.trim().length >= MIN_LENGTH,
  fn: ({ query, calendars }) => ({ query: query.trim(), calendars, id: ++lastId }),
  target: searchFx,
});

const pauseEndsFx = createEffect<{ ms: number; id: number }, void>(({ ms }) => new Promise((done) => setTimeout(done, ms)));
/** a search Google held back for too many requests goes again after the wait, unless another one came meanwhile */
const heldBack = merge([
  searchFx.done.map(({ params, result }) => ({ id: params.id, ms: result.retryIn })),
  searchFx.fail.map(({ params, error }) => ({ id: params.id, ms: error.retryIn })),
]).filterMap(({ id, ms }) => (ms === undefined ? undefined : { id, ms }));
sample({ clock: heldBack, target: pauseEndsFx });
sample({
  clock: pauseEndsFx.done,
  source: $searched,
  filter: (searched, { params }) => searched && params.id === lastId,
  fn: () => undefined,
  target: searchRequested,
});
