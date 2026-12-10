import { createEffect, sample } from "effector";
import { subscribe } from "../shared/api/bus";
import { readAppearance } from "../shared/lib/appearance";
import { readTheme } from "../shared/lib/theme";
import { track } from "../shared/telemetry";
import { settleFx } from "./calm-hint";
import { readUiSound } from "./ui-sound";

const tellLookFx = createEffect(() => {
  const { style, accent } = readAppearance();
  track("look", { style, palette: accent, theme: readTheme(), sounds: readUiSound() ? "on" : "off" });
});

sample({ clock: settleFx.done, target: tellLookFx });
for (const changed of ["appearance-changed", "theme-changed", "ui-sound-changed"] as const) subscribe(changed, () => tellLookFx());
