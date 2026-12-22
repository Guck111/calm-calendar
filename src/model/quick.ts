import { createEffect, createEvent, merge, sample } from "effector";
import { broadcast } from "../shared/api/bus";
import { saveEvent } from "../shared/api/calendar";
import type { AppError, EventDraft } from "../shared/api/types";
import { track } from "../shared/telemetry";
import { sessionLost } from "./auth";
import { actionStarted, rereadRequested } from "./events";

/** N key: move the cursor to the quick add input */
export const quickFocusRequested = createEvent();

export const quickCreateFx = createEffect<EventDraft, void, AppError>(saveEvent);

sample({ clock: quickCreateFx, fn: () => undefined, target: actionStarted });
const mayBeInGoogle = merge([quickCreateFx.done, quickCreateFx.failData.filter({ fn: (e) => Boolean(e.draft) })]);
sample({ clock: mayBeInGoogle, fn: () => undefined, target: rereadRequested });
mayBeInGoogle.watch(() => broadcast("events-changed", { from: "main" }));
quickCreateFx.done.watch(() => track("event_created", { via: "quick_add" }));

sample({
  clock: quickCreateFx.failData,
  filter: (e) => e.kind === "not_signed_in",
  target: sessionLost,
});
