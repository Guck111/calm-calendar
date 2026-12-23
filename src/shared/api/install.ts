import { invoke } from "./invoke";
import { inTauri } from "./bus";
import { readJson } from "@/shared/lib/storage";

const MOCK_KEY = "calm.mockEarlierRun";

export const readFirstRun = async (): Promise<boolean> =>
  inTauri ? invoke<boolean>("first_run") : readJson<unknown>(MOCK_KEY, false) !== true;
