// Microsoft Store: whether the app was installed from it, for the rating card and the words of the update card, and its
// rating dialog, which the installers from GitHub do not have.
import { invoke } from "./invoke";
import { inTauri } from "./bus";
import { readJson } from "@/shared/lib/storage";

/** in the browser (npm run dev, interface tests) the Store build is played by this localStorage switch */
const MOCK_KEY = "calm.mockStore";

export const isStoreBuild = async (): Promise<boolean> =>
  inTauri ? invoke<boolean>("store_rating_available") : readJson<unknown>(MOCK_KEY, false) === true;

/** The Store's own "Rate and review" dialog over the main window */
export const requestStoreRating = async (): Promise<void> => {
  if (inTauri) await invoke("request_store_rating");
};
