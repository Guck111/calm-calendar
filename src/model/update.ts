// A newer version found on GitHub, or in Microsoft Store by the Store build (Rust checks a minute after the start, then once a day).
// The corner card offers it; "Later" hides it until a newer version is found, in the Store build for a week at most. A release taken back is no longer offered.
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { foundUpdate, installUpdate, type NotInstalled, updateNotInstalled } from "../shared/api/update";
import { daysBetween, fromDateKey, toDateKey } from "../shared/lib/date";
import { logError } from "../shared/lib/log";
import { readJson, writeJson } from "../shared/lib/storage";
import { $statsNoticeOpen } from "./stats-notice";
import { $storeBuild } from "./store-build";
import { $today } from "./view";
import { welcomeClosed, welcomeRequested } from "./welcome";

export type { NotInstalled };

const KEY = "calm.updateLater";
const DAY_KEY = "calm.updateLaterDay";
const STORE_LATER_DAYS = 7;

/** the window is ready to show an update: asks what Rust found before it was listening */
export const updateWanted = createEvent();
/** what a check found, null: nothing newer, also a release taken back */
export const updateFound = createEvent<string | null>();
export const updateLater = createEvent();
export const updateInstallClicked = createEvent();

export const readUpdateFx = createEffect(foundUpdate);
export const installUpdateFx = createEffect(installUpdate);
export const readNotInstalledFx = createEffect(updateNotInstalled);

export const $installing = installUpdateFx.pending;

/** a find that came after the window asked what Rust found: the answer is older and changes nothing */
const $foundSinceAsked = createStore(false)
  .on(updateFound, () => true)
  .reset(readUpdateFx);
export const $updateVersion = createStore<string | null>(null);
// the card offering the update being installed stays until the app closes
const $newsToTheCard = combine($foundSinceAsked, $installing, (found, installing) => !found && !installing);
sample({ clock: readUpdateFx.doneData, filter: $newsToTheCard, target: $updateVersion });
sample({ clock: updateFound, filter: $installing.map((installing) => !installing), target: $updateVersion });

const $laterVersion = createStore(readJson<string | null>(KEY, null));
$laterVersion.watch((version) => writeJson(KEY, version));

const storedDay = readJson<unknown>(DAY_KEY, null);
/** the day "Later" was pressed ("2026-12-09") */
const $laterDay = createStore(typeof storedDay === "string" ? storedDay : null);
$laterDay.watch((day) => writeJson(DAY_KEY, day));

/** The Store may name the installed version, the same for every update until one is installed, so there "Later" holds
 *  for a week only */
const $putOff = combine(
  $updateVersion,
  $laterVersion,
  $laterDay,
  $today,
  $storeBuild,
  (version, later, day, today, store) => version === later && (!store || (day !== null && Math.abs(daysBetween(fromDateKey(day), today)) < STORE_LATER_DAYS)),
);

/** "What Calm Calendar can do" asked for from the Ctrl+K menu in this run. The first-start card left open since an
 *  earlier run is not: it would hold the update back for good, so it gives way to the update card (src/ui/Welcome.tsx) */
const $welcomeAsked = createStore(false).on(welcomeRequested, () => true).reset(welcomeClosed);

/** the version whose install failed in this run, until it is tried again or put off: a newer one found since was never
 *  tried */
const $failedVersion = createStore<string | null>(null).reset(installUpdateFx, updateLater);
sample({ clock: installUpdateFx.fail, source: $updateVersion, target: $failedVersion });
export const $installFailed = combine($failedVersion, $updateVersion, (failed, version) => failed !== null && failed === version);
/** the version the corner card offers; none while there is nothing new or another card is on screen, unless it installs
 *  or has just failed to, also when the install was started from the side panel after "Later" */
export const $offeredUpdate = combine(
  $updateVersion,
  $putOff,
  $welcomeAsked,
  $statsNoticeOpen,
  $installing,
  $installFailed,
  // one corner card at a time; the rating card and the card about Calm wait for this one
  (version, putOff, welcomeAsked, noticeOpen, installing, failed) =>
    installing || failed || (!putOff && !welcomeAsked && !noticeOpen) ? version : null,
);
/** tried again in this run: what Rust keeps about the update that did not install is no longer news */
const $triedAgain = createStore(false).on(installUpdateFx, () => true);
/** the update started before this run did not install: the old version was started again */
export const $notInstalled = createStore<NotInstalled>(null).reset(installUpdateFx);
sample({ clock: readNotInstalledFx.doneData, filter: $triedAgain.map((tried) => !tried), target: $notInstalled });

sample({ clock: updateWanted, target: [readUpdateFx, readNotInstalledFx] });
// an MSI update that did not install while this run was open: Rust checks at once and then sends what it found
sample({ clock: updateFound, target: readNotInstalledFx });
sample({ clock: updateLater, source: $updateVersion, target: $laterVersion });
sample({ clock: updateLater, source: $today, fn: toDateKey, target: $laterDay });
sample({ clock: updateInstallClicked, target: installUpdateFx });

installUpdateFx.failData.watch((e) => logError("update failed", e));
