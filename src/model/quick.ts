import { createEffect, createEvent, merge, sample } from "effector";
import { addAsked, type EventAsked } from "@/shared/api/add-through-main";
import { DEMO } from "@/shared/api/demo";
import { saveEvent } from "@/shared/api/event-save";
import { splitRef } from "@/shared/api/ref";
import type { AppError, EventDraft } from "@/shared/api/types";
import type { FromJson } from "@/shared/lib/json";
import { track } from "@/shared/telemetry";
import { $demo, sessionLost } from "./auth";
import { actionStarted, rereadRequested } from "./events";

/** N key: move the cursor to the quick add input */
export const quickFocusRequested = createEvent();

export const quickCreateFx = createEffect<EventDraft, void, AppError>(saveEvent);

sample({ clock: quickCreateFx, fn: () => undefined, target: actionStarted });
const mayBeInGoogle = merge([quickCreateFx.done, quickCreateFx.failData.filter({ fn: (e) => Boolean(e.draft) })]);
sample({ clock: mayBeInGoogle, fn: () => undefined, target: rereadRequested });
/** from the widget or the quick add window */
export const quickAsked = createEvent<FromJson<EventAsked>>();
sample({
  clock: quickAsked,
  source: $demo,
  filter: (demo, { draft }) => (splitRef(draft.calendarId).account === DEMO) === demo,
  fn: (_, asked) => asked,
  target: createEffect((asked: FromJson<EventAsked>) => addAsked(asked, quickCreateFx)),
});

quickCreateFx.done.watch(() => track("event_created", { via: "quick_add" }));

sample({
  clock: quickCreateFx.failData,
  filter: (e) => e.kind === "not_signed_in",
  target: sessionLost,
});
