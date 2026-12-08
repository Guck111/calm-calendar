// A newer version of the installer builds found on GitHub (Rust checks a minute after the start, then once a day).
// The corner card offers it; "Later" hides it until a newer version is found. A release taken back is no longer offered.
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { foundUpdate, installUpdate, type NotInstalled, updateNotInstalled } from "../shared/api/update";
import { logError } from "../shared/lib/log";
import { readJson, writeJson } from "../shared/lib/storage";
import { $statsNoticeOpen } from "./stats-notice";
import { welcomeClosed, welcomeRequested } from "./welcome";

export type { NotInstalled };

const KEY = "calm.updateLater";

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
sample({ clock: readUpdateFx.doneData, filter: $foundSinceAsked.map((found) => !found), target: $updateVersion });
// the card offering the update being installed stays until the app closes
sample({ clock: updateFound, filter: $installing.map((installing) => !installing), target: $updateVersion });

const $laterVersion = createStore(readJson<string | null>(KEY, null));
$laterVersion.watch((version) => writeJson(KEY, version));

/** "What Calm Calendar can do" asked for from the Ctrl+K menu in this run. The first-start card left open since an
 *  earlier run is not: it would hold the update back for good, so it gives way to the update card (src/ui/Welcome.tsx) */
const $welcomeAsked = createStore(false).on(welcomeRequested, () => true).reset(welcomeClosed);

/** the version the corner card offers; none while there is nothing new or another card is on screen, unless it installs */
export const $offeredUpdate = combine(
  $updateVersion,
  $laterVersion,
  $welcomeAsked,
  $statsNoticeOpen,
  $installing,
  // one corner card at a time; the rating card is in the Store build only, which never finds an update
  (version, later, welcomeAsked, noticeOpen, installing) =>
    installing || (version !== later && !welcomeAsked && !noticeOpen) ? version : null,
);
export const $installFailed = createStore(false).on(installUpdateFx.fail, () => true).reset(installUpdateFx);
/** the update started before this run did not install: the old version was started again */
export const $notInstalled = createStore<NotInstalled>(null).on(readNotInstalledFx.doneData, (_, notInstalled) => notInstalled).reset(installUpdateFx);

sample({ clock: updateWanted, target: [readUpdateFx, readNotInstalledFx] });
// an MSI update that did not install while this run was open: Rust checks at once and then sends what it found
sample({ clock: updateFound, target: readNotInstalledFx });
sample({ clock: updateLater, source: $updateVersion, target: $laterVersion });
sample({ clock: updateInstallClicked, target: installUpdateFx });

installUpdateFx.failData.watch((e) => logError("update failed", e));
