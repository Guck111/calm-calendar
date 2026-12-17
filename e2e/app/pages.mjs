/** The main window and the widget are created at every start, shown or not */
const START_WINDOWS = 2;

/** <title> of index.html */
const TITLE = "Calm Calendar";

/** Every window of a starting app has its page, by the DevTools target list. The address of a target is where the
 *  window goes, its title is of the page it has: a driver attached between the two leaves it on about:blank for good */
export const startWindowsLoaded = (targets) => {
  const pages = targets.filter((t) => t.type === "page");
  return pages.length >= START_WINDOWS && pages.every((t) => t.title === TITLE);
};

/** The windows a start lists at its DevTools port, for the error of a start that never got ready */
export const startWindowsSeen = (targets) =>
  targets
    .filter((t) => t.type === "page")
    .map((t) => `${t.url || "no address"} (${t.title || "no title"})`)
    .join(", ") || "no windows";
