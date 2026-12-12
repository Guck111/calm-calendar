import { createEffect, createEvent, createStore, sample } from "effector";
import { subscribe } from "../shared/api/bus";
import { readAppearance } from "../shared/lib/appearance";
import { readTheme } from "../shared/lib/theme";
import { readWidgetView } from "../shared/lib/widget-view";
import { track } from "../shared/telemetry";
import { settleFx } from "./calm-hint";
import { readUiSound } from "./ui-sound";

const tellLookFx = createEffect(() => {
  const { style, accent } = readAppearance();
  track("look", { style, palette: accent, theme: readTheme(), sounds: readUiSound() ? "on" : "off", widget: readWidgetView() });
});

const lookChanged = createEvent();
const $settled = createStore(false).on(settleFx.done, () => true);

sample({ clock: settleFx.done, target: tellLookFx });
sample({ clock: lookChanged, filter: $settled, target: tellLookFx });
for (const changed of ["appearance-changed", "theme-changed", "ui-sound-changed", "widget-view-changed"] as const) subscribe(changed, () => lookChanged());
