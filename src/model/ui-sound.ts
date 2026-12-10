// Quiet UI sounds: off by default, stored in this app and followed by every window. Picking up, moving and
// dropping an event, ticking a task and switching the side panel ask for a sound; it plays only while they are on.
import { createEffect, createEvent, createStore, sample } from "effector";
import { broadcast, subscribe } from "../shared/api/bus";
import { createSfx, type Sound } from "../shared/lib/sfx";
import { readJson, writeJson } from "../shared/lib/storage";

const KEY = "calm.uiSound";

/** turned on or off in this window */
export const uiSoundToggled = createEvent<boolean>();
/** turned on or off in another window: what it stored counts, not the message, which may be a late echo */
const uiSoundFollowed = createEvent();
export const soundPlayed = createEvent<Sound>();

export const readUiSound = (): boolean => readJson<unknown>(KEY, false) === true;

export const $uiSound = createStore(readUiSound())
  .on(uiSoundToggled, (_, on) => on)
  .on(uiSoundFollowed, readUiSound);

uiSoundToggled.watch((on) => {
  writeJson(KEY, on);
  broadcast("ui-sound-changed", on);
});
subscribe("ui-sound-changed", () => uiSoundFollowed());

const sfx = createSfx();
const playFx = createEffect((sound: Sound) => sfx(sound));

sample({ clock: soundPlayed, filter: $uiSound, target: playFx });
// turned on: the choice is heard
sample({ clock: uiSoundToggled, filter: (on) => on, fn: (): Sound => "switch", target: playFx });
