import { createEffect, createEvent, createStore, sample } from "effector";
import { inTauri } from "../shared/api/bus";
import { invoke } from "../shared/api/invoke";
import { logError } from "../shared/lib/log";

export const settingsRequested = createEvent();
export const settingsClosed = createEvent();

export const openSettingsFx = createEffect(() => invoke("open_settings"));

export const $settingsDialogOpen = createStore(false)
  .on(settingsRequested, () => !inTauri)
  .reset(settingsClosed);

sample({ clock: settingsRequested, filter: () => inTauri, target: openSettingsFx });
openSettingsFx.failData.watch((e) => logError("the settings window did not open", e));
