// A newer version of the installer builds found on GitHub (Rust checks a minute after the start, then once a day).
// The corner card offers it; "Later" hides it until a newer version is found.
import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { foundUpdate, installUpdate } from "../shared/api/update";
import { logError } from "../shared/lib/log";
import { readJson, writeJson } from "../shared/lib/storage";
import { $statsNoticeOpen } from "./stats-notice";
import { $welcomeOpen } from "./welcome";

const KEY = "calm.updateLater";

/** the window is ready to show an update: asks what Rust found before it was listening */
export const updateWanted = createEvent();
export const updateFound = createEvent<string>();
export const updateLater = createEvent();
export const updateInstallClicked = createEvent();

export const readUpdateFx = createEffect(foundUpdate);
export const installUpdateFx = createEffect(installUpdate);

export const $updateVersion = createStore<string | null>(null)
  .on(readUpdateFx.doneData, (version, found) => found ?? version)
  .on(updateFound, (_, found) => found);

const $laterVersion = createStore(readJson<string | null>(KEY, null));
$laterVersion.watch((version) => writeJson(KEY, version));

/** the version the corner card offers; none while there is nothing new or another card is on screen */
export const $offeredUpdate = combine(
  $updateVersion,
  $laterVersion,
  $welcomeOpen,
  $statsNoticeOpen,
  // one corner card at a time; the rating card is in the Store build only, which never finds an update
  (version, later, welcomeOpen, noticeOpen) => (version !== later && !welcomeOpen && !noticeOpen ? version : null),
);

export const $installing = installUpdateFx.pending;
export const $installFailed = createStore(false).on(installUpdateFx.fail, () => true).reset(installUpdateFx);

sample({ clock: updateWanted, target: readUpdateFx });
sample({ clock: updateLater, source: $updateVersion, target: $laterVersion });
sample({ clock: updateInstallClicked, target: installUpdateFx });

installUpdateFx.failData.watch((e) => logError("update failed", e));
