// The list of a time field and the calendar of a date field: a small window under its field, over everything.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

const GAP = 4;

/** The mark of a popup's root: it stands in document.body, outside the form of its field */
export const FIELD_POPUP = "data-field-popup";

/** Whether a node is inside the list or calendar of a field: a form that saves when the focus leaves it
 *  should treat the focus there as still its own */
export const inFieldPopup = (node: EventTarget | null): boolean =>
  node instanceof Element && node.closest(`[${FIELD_POPUP}]`) !== null;

/** Places the popup under its field, or over it when there is no room below; in right-to-left the end edges
 *  line up. A press or the focus elsewhere, a scroll of the page under it or a new window size close it,
 *  as the browser's own pickers close once the focus leaves their field. `placed` turns true once it stands
 *  where it belongs: until then it is hidden */
export const useFieldPopup = (anchor: HTMLElement, onClose: (refocus: boolean) => void) => {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const rtl = document.documentElement.dir === "rtl";
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const r = anchor.getBoundingClientRect();
    const below = r.bottom + GAP + node.offsetHeight <= window.innerHeight;
    const top = below ? r.bottom + GAP : Math.max(GAP, r.top - GAP - node.offsetHeight);
    const start = rtl ? r.right - node.offsetWidth : r.left;
    setPlace({ top, left: Math.max(GAP, Math.min(start, window.innerWidth - node.offsetWidth - GAP)) });
  }, [anchor, rtl]);

  useEffect(() => {
    // the focus in the popup goes back to the field first: a focused node that is taken away leaves the focus
    // nowhere, and a form that saves when the focus leaves it would never hear where it went
    const shut = () => closeRef.current(!!root.current?.contains(document.activeElement));
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (root.current?.contains(target) || anchor.contains(target)) return;
      // the focus has already left for another node: it stays there
      if (e.type === "focusin") closeRef.current(false);
      else shut();
    };
    const resized = shut;
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", resized);
    };
  }, [anchor]);

  const style: CSSProperties = place ?? { visibility: "hidden" };
  return { root, rtl, placed: place !== null, style };
};
