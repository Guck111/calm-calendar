import { createEffect, createStore, sample } from "effector";
import { isStoreBuild } from "../shared/api/store";
import { appStarted } from "./auth";

export const checkStoreFx = createEffect(isStoreBuild);

/** installed from Microsoft Store */
export const $storeBuild = createStore(false).on(checkStoreFx.doneData, (_, yes) => yes);

sample({ clock: appStarted, target: checkStoreFx });
