// localStorage as the engine of the windows really keeps it. A page has a copy of its own and writes to it at once; the
// engine and the other pages hear of the write a moment later, and the engine puts all it has on the disk after 5 seconds
// to a minute. Read in the code of Chromium: cached_storage_area.cc and storage_area_map.cc (the page),
// storage_area_impl.cc and local_storage_impl.cc (the engine). Left out, as the
// log of deletions has one page that writes it:
// - pages that write at once may pass the limit together. The engine refuses what is more than 100 KB over it, and the
//   page takes its write back without an error (KeyChangeFailed); here it accepts all;
// - the engine and all the other pages hear of a write at the same moment.

type Page = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type OpenPage = { page: Page; sees: Map<string, string>; unheard: string[] };
type Write = { by: OpenPage; key: string; value: string | null };

/** 10 MB, two bytes for each character of the keys and the values */
const MOST_CHARACTERS = (10 * 1024 * 1024) / 2;
const sizeOf = (items: Map<string, string>) => [...items].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
const put = (items: Map<string, string>, key: string, value: string | null) => void (value === null ? items.delete(key) : items.set(key, value));

/** A computer with the app on it: `disk` is what an earlier run left there */
export const computerWith = (disk: Record<string, string> = {}, { refused = false } = {}) => {
  let onDisk = new Map(Object.entries(disk));
  let inEngine = new Map(onDisk);
  let pages: OpenPage[] = [];
  let onTheWay: Write[] = [];

  const allow = () => {
    if (refused) throw new DOMException("Access is denied for this document.", "SecurityError");
  };
  const send = (by: OpenPage, key: string, value: string | null) => {
    // a page that is gone writes nothing
    if (!pages.includes(by)) return;
    put(by.sees, key, value);
    by.unheard.push(key);
    onTheWay.push({ by, key, value });
  };

  const open = (): Page => {
    const sees = new Map(inEngine);
    const page: Page = {
      getItem: (key) => (allow(), sees.get(key) ?? null),
      setItem: (key, value) => {
        allow();
        const before = sees.get(key);
        // a shorter value always fits, also when there is no room at all
        const grows = before === undefined || value.length > before.length;
        if (grows && sizeOf(new Map(sees).set(key, value)) > MOST_CHARACTERS) {
          throw new DOMException(`Setting the value of '${key}' exceeded the quota.`, "QuotaExceededError");
        }
        send(opened, key, value);
      },
      removeItem: (key) => {
        allow();
        if (sees.has(key)) send(opened, key, null);
      },
    };
    const opened: OpenPage = { page, sees, unheard: [] };
    pages.push(opened);
    return page;
  };

  /** The writes reach the engine and the other pages: all in their order, or those of one page before the rest. Until a
   *  page hears of its own write of a key, it does not take one of another page */
  const arrive = (from?: Page) => {
    const arrived = onTheWay.filter(({ by }) => !from || by.page === from);
    onTheWay = from ? onTheWay.filter(({ by }) => by.page !== from) : [];
    for (const { by, key, value } of arrived) {
      put(inEngine, key, value);
      by.unheard.splice(by.unheard.indexOf(key), 1);
      for (const other of pages) if (other !== by && !other.unheard.includes(key)) put(other.sees, key, value);
    }
  };
  /** the engine writes to the disk what has reached it by now */
  const flush = () => void (onDisk = new Map(inEngine));

  return {
    open,
    arrive,
    flush,
    /** a page fell over: what it wrote is on its way already and arrives */
    crash: (page: Page) => {
      pages = pages.filter((p) => p.page !== page);
      arrive(page);
    },
    /** the app was closed */
    quit: () => {
      arrive();
      flush();
      pages = [];
    },
    /** the engine was killed or the power went: only the disk is left */
    kill: () => {
      pages = [];
      onTheWay = [];
      inEngine = new Map(onDisk);
    },
    /** something else takes the room, but for so many characters */
    fill: (free = 0) => {
      const key = "filler";
      arrive();
      open().removeItem(key);
      arrive();
      const room = MOST_CHARACTERS - sizeOf(inEngine) - key.length - free;
      if (room >= 0) open().setItem(key, "x".repeat(room));
      arrive();
    },
    /** what a page would read once all writes have arrived */
    read: (key: string): string | null => (onTheWay.filter((write) => write.key === key).at(-1) ?? { value: inEngine.get(key) ?? null }).value,
  };
};
