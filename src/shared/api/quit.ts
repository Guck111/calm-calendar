// The person quits the app: its windows are gone from the screen, and the pages have a short time to send the changes
// that still wait for an earlier one (src-tauri/src/quit.rs)
import { subscribe } from "./bus";
import { invoke } from "./invoke";
import { keptOnDisk } from "./kept";
import { changesSent } from "./write-queue";

const beforeAnswer: (() => void)[] = [];
/** what still waits for the person is sent now: they will not come back to it */
export const onQuit = (send: () => void): void => void beforeAnswer.push(send);

export const answerQuit = (): (() => void) =>
  subscribe("quit-asked", () => {
    beforeAnswer.forEach((send) => send());
    void changesSent().then(keptOnDisk).then(() => invoke("quit_ready"));
  });
