import type { AppError } from "./types";

/** as src-tauri/src/mine.rs has them */
const [MAX_ID, MAX_BODY, MAX_RECORDS] = [200, 256 * 1024, 1000];
const sizeOf = (text: string): number => new TextEncoder().encode(text).length;

/** mine.db as Rust keeps it: all of a write or nothing, and what is too long is refused */
export const mineOn = (disk: Map<string, string>) => ({
  mineRead: async (): Promise<[string, string][]> => [...disk],
  mineWrite: async (put: [string, string][], remove: string[]): Promise<void> => {
    const isRefused = put.length + remove.length > MAX_RECORDS || [...put.map(([id]) => id), ...remove].some((id) => !id || sizeOf(id) > MAX_ID) || put.some(([, body]) => sizeOf(body) > MAX_BODY);
    if (isRefused) throw { kind: "other", message: "mine.db: a write of a wrong size" } satisfies AppError;
    for (const [id, body] of put) disk.set(id, body);
    for (const id of remove) disk.delete(id);
  },
});
