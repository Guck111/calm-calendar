import { createEvent, createStore } from "effector";
import type { EventDraft } from "../shared/api/types";

export const quickTyped = createEvent<string>();
export const quickRefused = createEvent<Partial<EventDraft> | undefined>();

type QuickLine = { text: string; sent?: Partial<EventDraft> };

export const $quickLine = createStore<QuickLine>({ text: "" })
  .on(quickTyped, (_, text) => ({ text }))
  .on(quickRefused, (line, draft) => ({ ...line, sent: { ...line.sent, ...draft } }));
