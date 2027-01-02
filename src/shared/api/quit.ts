// The person quits the app: its windows are gone from the screen, and the pages have a short time to send the changes
// that still wait for an earlier one (src-tauri/src/quit.rs)
import { subscribe } from "./bus";
import { invoke } from "./invoke";
import { changesSent } from "./write-queue";

const beforeAnswer: (() => void)[] = [];
/** what still waits for the person is sent now: they will not come back to it */
export const onQuit = (send: () => void): void => void beforeAnswer.push(send);

/** Rust waits 5 seconds for the pages; asked longer ago, the app was started again and stays */
const QUITS_WITHIN_MS = 10_000;
let askedAt = -Infinity;
export const isQuitting = (): boolean => Date.now() - askedAt < QUITS_WITHIN_MS;

export const answerQuit = (): (() => void) =>
  subscribe("quit-asked", () => {
    askedAt = Date.now();
    beforeAnswer.forEach((send) => send());
    void changesSent().then(() => invoke("quit_ready"));
  });
