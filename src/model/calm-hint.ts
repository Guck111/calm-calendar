import { combine, createEffect, createEvent, createStore, sample } from "effector";
import { broadcast } from "../shared/api/bus";
import { readFirstRun } from "../shared/api/install";
import { firstAppearance, hasStoredAppearance, readAppearance, saveAppearance } from "../shared/lib/appearance";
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
  if (appearanceKept && typeof stored === "boolean") return stored;
  const isFirstRun = await firstRun();
  if (!appearanceKept) saveAppearance(firstAppearance(isFirstRun));
  const due = typeof stored === "boolean" ? stored : !isFirstRun;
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

sample({ clock: styleChanged, source: $calmHintDue, filter: (due) => due && readAppearance().style === "calm", target: calmChosen });

[calmHintClosed, calmHintOpened, calmChosen].forEach((answered) => answered.watch(() => writeJson(KEY, false)));
const $seenTold = createStore(false);
const seenFirst = sample({ clock: calmHintSeen, source: $seenTold, filter: (told) => !told });
$seenTold.on(seenFirst, () => true);
seenFirst.watch(() => track("calm_hint", { action: "shown" }));
calmHintOpened.watch(() => track("calm_hint", { action: "open" }));
calmHintClosed.watch(() => track("calm_hint", { action: "close" }));
settleFx.failData.watch((e) => logError("the first start of the Calm style was not settled", e));
