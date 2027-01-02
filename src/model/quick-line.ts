import { createEvent, createStore } from "effector";
import { isRemoved } from "@/shared/api/active-account";
import { splitRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { addDays, fromDateKey } from "@/shared/lib/date";
import type { QuickResult } from "@/shared/lib/quick";
import { languageChanged } from "./locale";

export const quickTyped = createEvent<string>();
/** the line was sent and not saved, and the event may be there. read: what the line was read as */
type Sent = { draft: EventDraft; read: QuickResult };
export const quickMayBeAdded = createEvent<Sent>();
/** why the line was not saved; null once it is tried again */
export const quickFailed = createEvent<string | null>();
export const quickSaving = createEvent<boolean>();

type QuickLine = { text: string; sent?: Sent };

export const $quickLine = createStore<QuickLine>({ text: "" })
  .on(quickTyped, (_, text) => ({ text }))
  .on(quickMayBeAdded, (line, sent) => ({ ...line, sent }));

/** The same line again is the same event, unless its account was taken off. An all-day one stays on its days, whatever the
 *  zone of Windows is by now */
export const sentBefore = ({ sent }: QuickLine): Sent | undefined => {
  if (!sent || isRemoved(splitRef(sent.draft.calendarId).account)) return undefined;
  const { draft, read } = sent;
  return read.allDay ? { draft, read: { ...read, start: fromDateKey(draft.startDate), end: addDays(fromDateKey(draft.endDate), 1) } } : sent;
};

/** waits with the line, also while the window asks to sign in again */
export const $quickError = createStore<string | null>(null)
  .on(quickFailed, (_, message) => message)
  .reset([quickTyped, languageChanged]);

export const $quickSaving = createStore(false).on(quickSaving, (_, saving) => saving);
