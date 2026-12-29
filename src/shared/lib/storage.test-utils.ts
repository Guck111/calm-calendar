// localStorage as the engine of the windows really keeps it, for the one page that writes a key. The page has a copy of its
// own and writes to it at once; the engine hears of the write a moment later, and puts all it has on the disk after 5
// seconds to a minute. Read in the code of Chromium: cached_storage_area.cc and storage_area_map.cc (the page),
// storage_area_impl.cc and local_storage_impl.cc (the engine)

type Page = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Write = { key: string; value: string | null };

/** 10 MB, two bytes for each character of the keys and the values */
const MOST_CHARACTERS = (10 * 1024 * 1024) / 2;
const sizeOf = (items: Map<string, string>) => [...items].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
const put = (items: Map<string, string>, { key, value }: Write) => void (value === null ? items.delete(key) : items.set(key, value));

/** A computer with the app on it: `disk` is what an earlier run left there */
export const computerWith = (disk: Record<string, string> = {}) => {
  let onDisk = new Map(Object.entries(disk));
  let inEngine = new Map(onDisk);
  let onTheWay: Write[] = [];
  /** what the page sees; a page that is gone has no copy here, and writes nothing */
  let open = new Map<string, string>();

  const arrive = () => {
    for (const write of onTheWay) put(inEngine, write);
    onTheWay = [];
  };
  /** the engine writes to the disk what has reached it by now */
  const flush = () => void (onDisk = new Map(inEngine));
  const isGone = () => void (open = new Map());

  return {
    open: (): Page => {
      const sees = new Map(inEngine);
      open = sees;
      const send = (write: Write) => {
        if (open !== sees) return;
        put(sees, write);
        onTheWay.push(write);
      };
      return {
        getItem: (key) => sees.get(key) ?? null,
        setItem: (key, value) => {
          const before = sees.get(key);
          // a shorter value always fits, also when there is no room at all
          const grows = before === undefined || value.length > before.length;
          if (grows && sizeOf(new Map(sees).set(key, value)) > MOST_CHARACTERS) {
            throw new DOMException(`Setting the value of '${key}' exceeded the quota.`, "QuotaExceededError");
          }
          send({ key, value });
        },
        removeItem: (key) => send({ key, value: null }),
      };
    },
    arrive,
    flush,
    /** the page fell over: what it wrote is on its way already and arrives */
    crash: () => {
      isGone();
      arrive();
    },
    /** the app was closed */
    quit: () => {
      isGone();
      arrive();
      flush();
    },
    /** the engine was killed or the power went: only the disk is left */
    kill: () => {
      isGone();
      onTheWay = [];
      inEngine = new Map(onDisk);
    },
    /** something else takes the room, but for so many characters */
    fill: (free = 0) => {
      arrive();
      for (const items of [inEngine, open]) {
        items.delete("filler");
        items.set("filler", "x".repeat(Math.max(0, MOST_CHARACTERS - sizeOf(items) - "filler".length - free)));
      }
    },
    /** what a page would read once all writes have arrived */
    read: (key: string): string | null => (onTheWay.filter((write) => write.key === key).at(-1) ?? { value: inEngine.get(key) ?? null }).value,
  };
};
