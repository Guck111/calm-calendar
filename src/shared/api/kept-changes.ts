// Which event is being changed lies on the disk (mine.db) from the press until Google answers, whatever the answer is. One
// found there at a start was cut off by the end of the app: whether it has arrived is not known, and the person is told.
import type { From } from "./changes";
import { DEMO } from "./demo";
import { isMineShut, writeMine } from "./mine";
import { isQuitting } from "./quit";
import { splitRef } from "./ref";

/** title and from: the event as the person knows it, with the day or the time asked for; eventId: a new event may have
 *  none yet; toldAt: when the window was first used with its line there, ms */
export type KeptChange = { id: string; kind: "change"; title: string; from: From; calendarId: string; eventId?: string; toldAt?: number };
type Asked = Omit<KeptChange, "id" | "kind" | "toldAt">;

/** @param send gets the promise to wait for before its first request, so that it takes its place in the queue at once.
 *  Without the file the change goes as if there were none
 *  @param isRefused whether a part of it was refused, though nothing was thrown */
export const kept = async <T>(asked: Asked, send: (written: Promise<void>) => Promise<T>, isRefused?: (result: T) => boolean): Promise<T> => {
  if (isMineShut() || splitRef(asked.calendarId).account === DEMO) return send(Promise.resolve());
  const change: KeptChange = { ...asked, id: crypto.randomUUID(), kind: "change" };
  const answered = (isBad: boolean) => {
    // the windows are gone from the screen: nobody reads why it was refused, so the next start tells
    if (isBad && isQuitting()) return;
    // one that is not erased gives a needless line at the next start, and nothing else
    void writeMine([], [change.id]).catch(() => {});
  };
  try {
    // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the id of no record
    const result = await send(writeMine([change], []).catch(() => {}));
    answered(Boolean(isRefused?.(result)));
    return result;
  } catch (e) {
    answered(true);
    throw e;
  }
};
