// A new event from the widget or the quick add window. They write nothing to Google: they ask the main window, where all
// changes of events go one after another, and wait for its answer.
import { t } from "@/shared/i18n";
import type { FromJson } from "@/shared/lib/json";
import { broadcast, inTauri, subscribe } from "./bus";
import { toAppError } from "./bridge";
import { newCreation, triedOnce } from "./create-once";
import { saveEvent } from "./event-save";
import { draftFromJson, eventBody } from "./google-events";
import type { AppError, EventDraft } from "./types";
import { asWrite } from "./write-queue";

/** id: of the event, made up where it was typed: asked for twice, it is still one. at: when, ms */
type Asked = { id: string; draft: EventDraft; at: number };
type Told = { id: string; error?: AppError; /** the main window has it and will tell how it ended */ isTaken?: true };

/** A busy main window takes nothing the person has been told was not added: it stops taking before the other stops waiting */
const TAKEN_WITHIN_MS = 3_000;
const WAITS_TO_BE_TAKEN_MS = 5_000;
/** several requests of 30 seconds at most; longer only when the main window is gone */
const WAITS_FOR_END_MS = 3 * 60_000;

const ask = (asked: Asked, unanswered: Partial<EventDraft>): Promise<void> => {
  let off = (): void => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<void>((done, fail) => {
    const giveUpIn = (ms: number, message: string) => {
      clearTimeout(timer);
      timer = setTimeout(() => fail({ kind: "timeout", message, draft: unanswered } satisfies AppError), ms);
    };
    off = subscribe<Told>("event-told", ({ id, error, isTaken }) => {
      if (id !== asked.id) return;
      if (isTaken) giveUpIn(WAITS_FOR_END_MS, t.errors.mayBeAdded(t.errors.createFailed));
      else if (error) fail(error);
      else done();
    }, () => {
      giveUpIn(WAITS_TO_BE_TAKEN_MS, t.errors.createFailed);
      broadcast("event-asked", { ...asked, at: Date.now() } satisfies Asked);
    });
  }).finally(() => {
    clearTimeout(timer);
    off();
  });
};

/** in a browser, without a main window, the page writes by itself */
export const addThroughMain = (draft: EventDraft): Promise<void> => {
  if (!inTauri) return saveEvent(draft);
  const creation = draft.creation ?? newCreation(draft.calendarId);
  return asWrite(() => ask({ id: creation.id, draft: { ...draft, creation }, at: Date.now() }, { creation: triedOnce(creation, eventBody(draft)) }));
};

/** The main window's side. @param add writes the event to Google */
export const addAsked = async ({ id, draft, at }: FromJson<Asked>, add: (draft: EventDraft) => Promise<void>): Promise<void> => {
  if (Date.now() - at > TAKEN_WITHIN_MS) return;
  const tell = (told: Omit<Told, "id">) => broadcast("event-told", { id, ...told } satisfies Told);
  tell({ isTaken: true });
  await add(draftFromJson(draft)).then(() => tell({}), (e: unknown) => tell({ error: toAppError(e) }));
};
export type { Asked as EventAsked };
