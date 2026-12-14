// A notice for people who updated from a version without usage statistics, or from one that sent less. The first-start
// card that tells about statistics is long closed for them. "OK" keeps statistics on, "Turn off" turns them off. Rust
// decides whether the notice is due and whether the app waits for the answer before it sends anything
// (src-tauri/src/telemetry/).
import { createEffect, createEvent, createStore, sample } from "effector";
import { logError } from "../shared/lib/log";
import { answerStatsNotice, readStatsNotice, setUsageStats } from "../shared/telemetry";
import { appStarted } from "./auth";

export const noticeKept = createEvent();
export const noticeTurnedOff = createEvent();
/** The switch in the Settings window was used while the notice was on screen: Rust already took that as the answer */
export const noticeAnsweredInSettings = createEvent();

export const checkNoticeFx = createEffect(readStatsNotice);
export const turnOffFx = createEffect(() => setUsageStats(false, "notice"));
export const answerFx = createEffect(answerStatsNotice);

// "Turn off" closes the notice only once statistics are really off; until then it stays and says what went wrong
export const $statsNoticeOpen = createStore(false)
  .on(checkNoticeFx.doneData, (_, pending) => pending)
  .reset([noticeKept, turnOffFx.done, noticeAnsweredInSettings]);

/** The app has said whether the notice is due, or could not: until then no other corner card shows, it would only flash */
export const $statsNoticeKnown = createStore(false).on(checkNoticeFx.finally, () => true);

export const $turnOffFailed = createStore(false).on(turnOffFx.fail, () => true).reset(noticeTurnedOff);

sample({ clock: appStarted, target: checkNoticeFx });
sample({ clock: noticeKept, target: answerFx });
sample({ clock: noticeTurnedOff, target: turnOffFx });
// answered only once statistics are really off: until then the notice returns at the next start, and statistics stay off only until the app quits
sample({ clock: turnOffFx.done, fn: () => undefined, target: answerFx });

turnOffFx.failData.watch((e) => logError("usage statistics were not turned off", e));
