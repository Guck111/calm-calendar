import { createEffect, createEvent, createStore, sample } from "effector";
import { broadcast, inTauri } from "@/shared/api/bus";
import { invoke } from "@/shared/api/invoke";
import { logError } from "@/shared/lib/log";
import type { SettingsSection } from "@/shared/lib/settings-section";

export const settingsRequested = createEvent();
export const settingsSectionRequested = createEvent<SettingsSection>();
export const settingsClosed = createEvent();

export const openSettingsFx = createEffect((section: SettingsSection | void) => {
  if (!section) return invoke("open_settings");
  // a window already open turns to the section, a new one gets it in its address
  broadcast("settings-section", section);
  return invoke("open_settings", { section });
});

export const $settingsDialogOpen = createStore(false)
  .on([settingsRequested, settingsSectionRequested], () => !inTauri)
  .reset(settingsClosed);

export const $settingsDialogSection = createStore<SettingsSection>("look")
  .on(settingsSectionRequested, (_, section) => section)
  .reset(settingsRequested);

sample({ clock: settingsRequested, filter: () => inTauri, target: openSettingsFx });
sample({ clock: settingsSectionRequested, filter: () => inTauri, target: openSettingsFx });
openSettingsFx.failData.watch((e) => logError("the settings window did not open", e));
