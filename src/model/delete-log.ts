// Deletion log on disk: a deletion goes into it as soon as it is chosen and leaves it only when Google has responded.
// If the app is closed earlier (Quit in the tray waits 5 seconds at most, the end of a Windows session or a crash does
// not wait, and the "this and following" request takes two steps), the deletion goes to Google after the next sign-in
// to its account
import { keptValue } from "@/shared/api/kept";
import { draftFromJson } from "@/shared/api/google-events";
import type { EventDraft, Scope } from "@/shared/api/types";
import { logError } from "@/shared/lib/log";
import type { FromJson } from "@/shared/lib/json";

export type Change = { draft: EventDraft; scope: Scope };

const log = keptValue("calm.pendingDeletes");

const read = (text: string | null): Change[] => {
  try {
    const saved = JSON.parse(text ?? "[]") as FromJson<Change[]>;
    return saved.filter((c) => c?.draft).map((c) => ({ ...c, draft: draftFromJson(c.draft) }));
  } catch {
    // the error itself quotes the text, which has titles of events
    logError("the log of waiting deletions is damaged");
    return [];
  }
};

/** what waited for Google when the last run ended */
export const deletesOfLastRun = read(log.value);
export const deletesNotInFile = log.notInFile;
export const writeDeletes = (list: Change[]): Promise<void> => log.keep(JSON.stringify(list));
