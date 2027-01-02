import { createEffect, createEvent, merge, sample } from "effector";
import { addAsked, type EventAsked } from "@/shared/api/add-through-main";
import { DEMO } from "@/shared/api/demo";
import { saveEvent } from "@/shared/api/event-save";
import { splitRef } from "@/shared/api/ref";
import type { AppError, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import type { FromJson } from "@/shared/lib/json";
import { track } from "@/shared/telemetry";
import { $demo, sessionLost } from "./auth";
import { actionStarted, calendarsTouched, rereadRequested } from "./events";

/** N key: move the cursor to the quick add input */
export const quickFocusRequested = createEvent();

export const quickCreateFx = createEffect<EventDraft, void, AppError>(saveEvent);

sample({ clock: quickCreateFx, fn: () => undefined, target: actionStarted });
/** the same for a small window: what the bar of this one says was not read by the person there */
const createAskedFx = createEffect<EventDraft, void, AppError>(saveEvent);
const created = merge([quickCreateFx.done, createAskedFx.done]);
const failed = merge([quickCreateFx.failData, createAskedFx.failData]);
const mayBeInGoogle = merge([created, failed.filter({ fn: (e) => Boolean(e.draft) })]);
// the small window that asked is to have it with the next read, also when Google did not answer
sample({
  clock: createAskedFx.finally,
  fn: ({ params }) => ({ calendarIds: [params.calendarId] }),
  target: calendarsTouched,
});
sample({ clock: mayBeInGoogle, fn: () => undefined, target: rereadRequested });
const refuse = (): Promise<never> => Promise.reject({ kind: "other", message: t.errors.createFailed } satisfies AppError);
/** from the widget or the quick add window */
export const quickAsked = createEvent<FromJson<EventAsked>>();
sample({
  clock: quickAsked,
  source: $demo,
  // The last sign-out or the first sign-in was a moment ago, and the small window does not know yet. A line asked for
  // before gets no answer: that it is not there could not be told for certain
  filter: (demo, { draft }) => (splitRef(draft.calendarId).account === DEMO) === demo || !draft.creation.tried.length,
  fn: (demo, asked) => ({ asked, isOurs: (splitRef(asked.draft.calendarId).account === DEMO) === demo }),
  target: createEffect(({ asked, isOurs }: { asked: FromJson<EventAsked>; isOurs: boolean }) => addAsked(asked, isOurs ? createAskedFx : refuse)),
});

created.watch(() => track("event_created", { via: "quick_add" }));

sample({
  clock: failed,
  filter: (e) => e.kind === "not_signed_in",
  target: sessionLost,
});
