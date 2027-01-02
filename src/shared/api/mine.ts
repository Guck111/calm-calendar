// What waits for Google, in mine.db: what is answered as written is on the disk. The records are of the page, Rust keeps
// them as texts under their ids.
import { logError } from "@/shared/lib/log";
import { mineRead, mineWrite } from "./bridge";
import { asWrite } from "./write-queue";

let last: Promise<unknown> = Promise.resolve();
/** Two writes sent at once may land in the other order: each waits for the answer to the one before */
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const turn = last.then(work);
  last = turn.catch(() => {});
  return turn;
};

let isShut = false;
/** the file did not open at the start of this page */
export const isMineShut = (): boolean => isShut;

/** In the order they were first written; whether each is whole is for the reader to check */
export const readMine = async (): Promise<unknown[]> => {
  isShut = true;
  const read = await inTurn(mineRead);
  isShut = false;
  const broken: string[] = [];
  const records = read.flatMap(([id, body]) => {
    try {
      // the id of the file and not of the text, which may be damaged: another record is never erased in its place
      return [{ ...(JSON.parse(body) as object), id }];
    } catch {
      logError("a record of mine.db is damaged");
      broken.push(id);
      return [];
    }
  });
  // nobody can read them; what the disk refuses to erase is tried at the next start
  if (broken.length) void writeMine([], broken).catch(() => {});
  return records;
};

/** All of it or nothing. The end of the app waits for it, as for a request to Google */
export const writeMine = (put: { id: string }[], remove: string[]): Promise<void> =>
  asWrite(() => inTurn(() => mineWrite(put.map((record) => [record.id, JSON.stringify(record)]), remove)));
