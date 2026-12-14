import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { broadcast } from "../shared/api/bus";
import { readFirstRun } from "../shared/api/install";
import { APPEARANCE_KEY, firstAppearance, hasStoredAppearance, readAppearance, saveAppearance } from "../shared/lib/appearance";
import { followStored } from "../shared/lib/follow-stored";
import { logError } from "../shared/lib/log";
import { readJson, writeJson } from "../shared/lib/storage";
import { track } from "../shared/telemetry";
import { appStarted } from "./auth";
import { settingsRequested } from "./settings-window";
import { $statsNoticeKnown, $statsNoticeOpen } from "./stats-notice";
import { $offeredUpdate } from "./update";
import { $welcomeOpen } from "./welcome";

const KEY = "calm.calmHint";

export const settleFirstStart = async (firstRun: () => Promise<boolean>): Promise<boolean> => {
  const appearanceKept = hasStoredAppearance();
  const stored = readJson<unknown>(KEY, null);
  const decided = typeof stored === "boolean";
  const isFirstRun = (!appearanceKept || !decided) && (await firstRun());
  if (!appearanceKept) saveAppearance(firstAppearance(isFirstRun));
  const due = (decided ? stored : !isFirstRun) && readAppearance().style !== "calm";
  writeJson(KEY, due);
  return due;
};

export const calmHintClosed = createEvent();
export const calmHintOpened = createEvent();
export const calmHintSeen = createEvent();
export const styleChanged = createEvent();
const calmChosen = createEvent();

export const settleFx = createEffect(() => settleFirstStart(readFirstRun));
export const showLookFx = createEffect(() => broadcast("settings-section", "look"));

export const $calmHintDue = createStore(false)
  .on(settleFx.doneData, (_, due) => due)
  .reset([calmHintClosed, calmHintOpened, calmChosen]);

/** Whether the card is due is decided, or could not be: until then the rating card would only flash before it */
export const $calmHintKnown = createStore(false).on(settleFx.finally, () => true);

export const $calmHintOpen = combine(
  $calmHintDue,
  $welcomeOpen,
  $statsNoticeKnown,
  $statsNoticeOpen,
  $offeredUpdate,
  (due, welcomeOpen, noticeKnown, noticeOpen, update) => due && !welcomeOpen && noticeKnown && !noticeOpen && update === null,
);

sample({ clock: appStarted, target: settleFx });
sample({ clock: calmHintOpened, target: [showLookFx, settingsRequested] });

followStored("appearance-changed", [{ key: APPEARANCE_KEY, reread: () => styleChanged() }]);
sample({ clock: styleChanged, source: $calmHintDue, filter: (due) => due && readAppearance().style === "calm", target: calmChosen });

[calmHintClosed, calmHintOpened, calmChosen].forEach((answered) => answered.watch(() => writeJson(KEY, false)));
const $seenTold = createStore(false);
const seenFirst = sample({ clock: calmHintSeen, source: $seenTold, filter: (told) => !told });
$seenTold.on(seenFirst, () => true);
seenFirst.watch(() => track("calm_hint", { action: "shown" }));
calmHintOpened.watch(() => track("calm_hint", { action: "open" }));
calmHintClosed.watch(() => track("calm_hint", { action: "close" }));
settleFx.failData.watch((e) => logError("the first start of the Calm style was not settled", e));
