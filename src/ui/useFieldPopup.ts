// The list of a time field and the calendar of a date field: a small window under its field, over everything.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { localeVersion } from "../shared/i18n";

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

const showInTopLayer = (popup: HTMLElement) => {
  if (!popup.showPopover) return;
  popup.popover = "manual";
  popup.showPopover();
};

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
    const node = root.current;
    if (!node) return;
    showInTopLayer(node);
    const placeIt = () => {
      const r = anchor.getBoundingClientRect();
      const below = r.bottom + GAP + node.offsetHeight <= window.innerHeight;
      const top = below ? r.bottom + GAP : Math.max(GAP, r.top - GAP - node.offsetHeight);
      const start = rtl ? r.right - node.offsetWidth : r.left;
      const left = Math.max(GAP, Math.min(start, window.innerWidth - node.offsetWidth - GAP));
      setPlace({ top, left });
    };
    placeIt();
    const placeOnceFormStandsStill = (e: AnimationEvent) => {
      if ((e.target as Node).contains(anchor)) placeIt();
    };
    document.addEventListener("animationend", placeOnceFormStandsStill, true);
    return () => {
      document.removeEventListener("animationend", placeOnceFormStandsStill, true);
      node.hidePopover?.();
    };
  }, [anchor, rtl, localeVersion]);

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
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", shut);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", shut);
    };
  }, [anchor]);

  const style: CSSProperties = place ?? { visibility: "hidden", top: 0, left: 0 };
  return { root, rtl, placed: place !== null, style };
};
