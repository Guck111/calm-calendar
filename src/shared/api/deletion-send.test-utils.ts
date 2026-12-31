import { type Deletion, deletionOf } from "@/model/deletion";
import { sendDeletion, type Sent } from "./deletion-send";
import type { AppError, EventDraft, Scope } from "./types";

/** A deletion chosen and let go at once, with every calendar listed and every account signed in.
 *  @throws what stopped it: the reason, the refusal, or why it waits */
export const deleteNow = async (draft: EventDraft, scope: Scope): Promise<Sent> => {
  const failures: AppError[] = [];
  const { copies, before }: Deletion = deletionOf({ draft, scope }, "made-up");
  const sent = await sendDeletion({
    copies, scope, until: before.until, isListed: () => true, isReached: () => true, isWanted: () => true, onFailure: (e) => failures.push(e),
  });
  if (sent.ends?.other) throw sent.ends.other;
  if (failures.length) throw failures[0];
  return sent;
};
