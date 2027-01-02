import { createEvent, createStore } from "effector";
import type { EventDraft } from "@/shared/api/types";
import type { QuickResult } from "@/shared/lib/quick";
import { languageChanged } from "./locale";

export const quickTyped = createEvent<string>();
/** read: what the line was sent as, when the event may be there */
export const quickRefused = createEvent<{ draft?: Partial<EventDraft>; read?: QuickResult }>();
/** why the line was not saved; null once it is tried again */
export const quickFailed = createEvent<string | null>();
export const quickSaving = createEvent<boolean>();

type QuickLine = { text: string; sent?: Partial<EventDraft>; read?: QuickResult };

export const $quickLine = createStore<QuickLine>({ text: "" })
  .on(quickTyped, (_, text) => ({ text }))
  .on(quickRefused, (line, { draft, read = line.read }) => ({ ...line, sent: { ...line.sent, ...draft }, read }));

/** waits with the line, also while the window asks to sign in again */
export const $quickError = createStore<string | null>(null)
  .on(quickFailed, (_, message) => message)
  .reset([quickTyped, languageChanged]);

export const $quickSaving = createStore(false).on(quickSaving, (_, saving) => saving);
