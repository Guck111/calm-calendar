// Turning the pages of the calendar fast (a held arrow key, quick clicks) loads only the period the turning stops on.
import { createEffect, createStore, merge, sample, type Store } from "effector";

/** Steps this close to each other, ms, are one long turn */
export const FAST_STEP_MS = 400;

/** stopped: the period to load, at once after a single step and when the steps end after quick ones;
 *  $turning: the period on screen still waits for that */
export const whenPagingStops = <T>(period: Store<T>) => {
  const waitFx = createEffect(() => new Promise<void>((done) => setTimeout(done, FAST_STEP_MS)));
  const $lastStep = createStore(0);
  const quickStep = sample({ clock: period.updates, source: $lastStep, fn: (at) => Date.now() - at < FAST_STEP_MS });
  $lastStep.on(quickStep, () => Date.now());
  sample({ clock: quickStep, filter: (quick) => quick, fn: () => undefined, target: waitFx });
  const single = quickStep.filter({ fn: (quick) => !quick });
  const ended = waitFx.pending.updates.filter({ fn: (turning) => !turning });
  return { stopped: merge([single, ended]).map(() => undefined), $turning: waitFx.pending };
};
