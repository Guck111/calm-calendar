import { createEffect, createEvent, createStore, sample } from "effector";
import { APPEARANCE_KEY, readAppearance } from "../shared/lib/appearance";
import { followStored } from "../shared/lib/follow-stored";
import { THEME_KEY, readTheme } from "../shared/lib/theme";
import { WIDGET_VIEW_KEY, readWidgetView } from "../shared/lib/widget-view";
import { track } from "../shared/telemetry";
import { settleFx } from "./calm-hint";
import { UI_SOUND_KEY, readUiSound } from "./ui-sound";

const tellLookFx = createEffect(() => {
  const { style, accent } = readAppearance();
  track("look", { style, palette: accent, theme: readTheme(), sounds: readUiSound() ? "on" : "off", widget: readWidgetView() });
});

const lookChanged = createEvent();
const $settled = createStore(false).on(settleFx.done, () => true);

sample({ clock: settleFx.done, target: tellLookFx });
sample({ clock: lookChanged, filter: $settled, target: tellLookFx });
for (const [changed, key] of [
  ["appearance-changed", APPEARANCE_KEY],
  ["theme-changed", THEME_KEY],
  ["ui-sound-changed", UI_SOUND_KEY],
  ["widget-view-changed", WIDGET_VIEW_KEY],
] as const)
  followStored(changed, [{ key, reread: () => lookChanged() }]);
