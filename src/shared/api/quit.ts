// The person quits the app: its windows are gone from the screen, and the pages have a short time to send the changes
// that still wait for an earlier one (src-tauri/src/quit.rs)
import { subscribe } from "./bus";
import { invoke } from "./invoke";
import { changesSent } from "./write-queue";

export const answerQuit = (): (() => void) =>
  subscribe("quit-asked", () => void changesSent().then(() => invoke("quit_ready")));
