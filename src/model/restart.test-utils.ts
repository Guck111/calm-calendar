// The app closed and started again: every module is loaded anew, and only what is on the disk is left of the run before
import { allSettled, fork } from "effector";
import { vi } from "vitest";
import type { RawEvent } from "@/shared/api/google-events";
import type { CalendarEvent, Scope } from "@/shared/api/types";

export const ME = "me@example.com";
export const CAL = `${ME}\u0000primary`;

export const start = async (emails: string[] = [ME]) => {
  vi.resetModules();
  const [undo, editor, events, auth, calendars, google] = await Promise.all([
    import("./undo"), import("./editor"), import("./events"), import("./auth"), import("./calendars"), import("@/shared/api/google-events"),
  ]);
  let accounts = emails;
  const scope = fork({
    handlers: [
      [undo.undoTimerFx, () => -1],
      [auth.fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: accounts.map((email) => ({ email, signedIn: true, features: [] })) })],
      [auth.signOutFx, async (account: string | void) => void (accounts = accounts.filter((email) => account && email !== account))],
      [calendars.fetchCalendarsFx, async () => ({ calendars: [], failed: [], lost: [] })],
      [events.fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
    ],
  });
  /** chosen, with "Undo" still on the screen */
  const choose = async (raw: RawEvent, chosen: Scope = "this", calendar = CAL) => {
    const event = google.toCalendarEvent(calendar, raw) as CalendarEvent;
    await allSettled(events.$events, { scope, params: [event] });
    await allSettled(editor.eventOpened, { scope, params: event });
    await allSettled(editor.deleteClicked, { scope });
    if (event.recurring) await allSettled(editor.scopeChosen, { scope, params: chosen });
  };
  return {
    signIn: () => allSettled(auth.fetchStatusFx, { scope }),
    signOut: (account: string) => allSettled(auth.signOutClicked, { scope, params: account }),
    choose,
    delete: async (raw: RawEvent, chosen?: Scope, calendar?: string) => {
      await choose(raw, chosen, calendar);
      await allSettled(undo.undoDismissed, { scope });
    },
    undo: () => allSettled(undo.undoClicked, { scope }),
    takeOver: () => allSettled(undo.deletesTakenOver, { scope }),
    waiting: () => scope.getState(undo.$deleteJournal).map(({ draft }) => draft.id),
    error: () => scope.getState(events.$actionError),
  };
};
