// Quiet UI sounds: off by default, stored in this app and followed by every window. Picking up, moving and
// dropping an event, ticking a task and switching the side panel ask for a sound; it plays only while they are on.
import { createEffect, createEvent, sample } from "effector";
import { broadcast } from "../shared/api/bus";
import { followStored } from "../shared/lib/follow-stored";
import { createSfx, type Sound } from "../shared/lib/sfx";
import { createStoredSetting } from "./stored-setting";

/** turned on or off in this window */
export const uiSoundToggled = createEvent<boolean>();
export const soundPlayed = createEvent<Sound>();

export const UI_SOUND_KEY = "calm.uiSound";
const uiSound = createStoredSetting(UI_SOUND_KEY, (v) => v === true);
export const readUiSound = uiSound.read;
export const $uiSound = uiSound.$value;
uiSound.changeOn(uiSoundToggled, (_, on) => on);
uiSound.changedHere.watch((on) => broadcast("ui-sound-changed", on));

/** turned on or off in another window */
export const followUiSound = () => followStored("ui-sound-changed", [uiSound]);

const sfx = createSfx();
const playFx = createEffect((sound: Sound) => sfx(sound));

sample({ clock: soundPlayed, filter: $uiSound, target: playFx });
// turned on: the choice is heard
sample({ clock: uiSoundToggled, filter: (on) => on, fn: (): Sound => "switch", target: playFx });
