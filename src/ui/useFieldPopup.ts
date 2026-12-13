// The list of a time field and the calendar of a date field: a small window under its field, over everything.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

const GAP = 4;

/** The mark of a popup's root: it stands outside the form of its field, in the page or in the modal window */
export const FIELD_POPUP = "data-field-popup";

/** Whether a node is inside the list or calendar of a field: a form that saves when the focus leaves it
 *  should treat the focus there as still its own */
export const inFieldPopup = (node: EventTarget | null): boolean =>
  node instanceof Element && node.closest(`[${FIELD_POPUP}]`) !== null;

/** Where the popup goes: into the modal window of its field, so that a screen reader, which hides all outside
 *  such a window, still reads it; into the page otherwise */
export const popupHost = (anchor: HTMLElement): HTMLElement =>
  anchor.closest<HTMLElement>('[aria-modal="true"]') ?? document.body;

/** Places the popup under its field, or over it when there is no room below; in right-to-left the end edges
 *  line up. A press or the focus elsewhere (the field's own button aside), a scroll of the page under it or
 *  a new window size close it, as the browser's own pickers close once the focus leaves them. `placed` turns
 *  true once it stands where it belongs: until then it is hidden */
export const useFieldPopup = (anchor: HTMLElement, onClose: (refocus: boolean) => void) => {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const rtl = document.documentElement.dir === "rtl";
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const placeIt = () => {
      const node = root.current;
      if (!node) return;
      const r = anchor.getBoundingClientRect();
      const below = r.bottom + GAP + node.offsetHeight <= window.innerHeight;
      const top = below ? r.bottom + GAP : Math.max(GAP, r.top - GAP - node.offsetHeight);
      const start = rtl ? r.right - node.offsetWidth : r.left;
      const left = Math.max(GAP, Math.min(start, window.innerWidth - node.offsetWidth - GAP));
      // where "fixed" counts from: the window, or a window around the field that moves as it opens
      const at = node.getBoundingClientRect();
      const origin = { top: at.top - (parseFloat(node.style.top) || 0), left: at.left - (parseFloat(node.style.left) || 0) };
      const next = { top: top - origin.top, left: left - origin.left };
      // straight onto the node as well: after an animation React would apply it a frame late, and for that
      // frame the popup would stand where the old origin put it
      node.style.top = `${next.top}px`;
      node.style.left = `${next.left}px`;
      setPlace(next);
    };
    placeIt();
    // a window that was still rising when the popup opened counts differently once it stands still
    const settled = (e: AnimationEvent) => {
      if (e.target instanceof Node && e.target.contains(anchor)) placeIt();
    };
    document.addEventListener("animationend", settled, true);
    return () => document.removeEventListener("animationend", settled, true);
  }, [anchor, rtl]);

  useEffect(() => {
    // the focus in the popup goes back to the field first: a focused node that is taken away leaves the focus
    // nowhere, and a form that saves when the focus leaves it would never hear where it went
    const shut = () => closeRef.current(!!root.current?.contains(document.activeElement));
    const outside = (e: Event) => {
      const target = e.target as Node;
      // the field's button opens and closes it itself; a press in the field's text closes it, as in the browser
      const button = target instanceof Element && target.closest("button") !== null && anchor.contains(target);
      if (root.current?.contains(target) || button) return;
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

  const style: CSSProperties = place ?? { visibility: "hidden", top: 0, left: 0 };
  return { root, rtl, placed: place !== null, style };
};
