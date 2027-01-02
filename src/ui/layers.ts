// The windows open over the page of a window, in the order they were opened: the card and the form, the menu of
// commands, "Free time", the side panel pulled out over the calendar. The last one is on top: it alone gets Escape
// (here), Tab (focus.ts) and the other keys (the calendar asks `isCovered`).
import { type RefObject, useLayoutEffect, useRef } from "react";

type Layer = { el: HTMLElement; onEscape: () => void; atBottom: boolean };

const layers: Layer[] = [];

/** the sign-in card makes all under it inert, also what opens there later */
const topLayer = (): Layer | undefined => layers.filter(({ el }) => !el.closest("[inert]")).at(-1);

/** the window on top, null for the page itself */
export const topWindow = (): HTMLElement | null => topLayer()?.el ?? null;

export const isOnList = (el: HTMLElement): boolean => layers.some((layer) => layer.el === el);

/** something is open over the calendar: its keys do not work */
export const isCovered = (): boolean => topLayer() !== undefined;

// one for all of them, and before the other listeners of the page: one press closes one window
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const top = topLayer();
  if (!top) return;
  e.stopImmediatePropagation();
  // held down it would close all of them
  if (!e.repeat) top.onEscape();
});

/** a window other than the card or the form of an event, which the calendar opens by itself, and the side panel under them */
const isOther = ({ el, atBottom }: Layer): boolean => !atBottom && !el.matches("[data-event-card]");
const listeners = new Set<(isOpen: boolean) => void>();
/** one window may open the next: what is told is how it is once both are done */
const tell = () => queueMicrotask(() => listeners.forEach((listener) => listener(layers.some(isOther))));
/** whether another window is open, at once and each time one opens or closes, until the returned function is called */
export const onOtherWindow = (listener: (isOpen: boolean) => void): (() => void) => {
  listeners.add(listener);
  listener(layers.some(isOther));
  return () => void listeners.delete(listener);
};

/** each window has its place among the others in CSS; one opened from a higher one has to be drawn over it */
const drawOver = (backdrop: HTMLElement, under: HTMLElement) => {
  const heightOf = (el: HTMLElement) => Number(getComputedStyle(el).zIndex);
  if (heightOf(backdrop) <= heightOf(under)) backdrop.style.zIndex = String(heightOf(under) + 1);
};

/** Puts a window on the list until the returned function is called. `atBottom`: it is drawn under the other windows, also
 *  when it opens after them */
export const openLayer = (el: HTMLElement, onEscape: () => void, atBottom = false): (() => void) => {
  const layer = { el, onEscape, atBottom };
  const under = topLayer()?.el;
  if (atBottom) layers.unshift(layer);
  else {
    layers.push(layer);
    if (under?.parentElement && el.parentElement) drawOver(el.parentElement, under.parentElement);
  }
  tell();
  return () => {
    layers.splice(layers.indexOf(layer), 1);
    tell();
  };
};

/** `content`: another one is another opening, as a new event in the window of a card: it comes on top again */
type Options = { open?: boolean; atBottom?: boolean; content?: unknown };

/** The window `ref` is on the list while it is open; `ref` is the window itself, inside of its backdrop */
export const useLayer = (ref: RefObject<HTMLElement | null>, onEscape: () => void, { open = true, atBottom = false, content }: Options = {}) => {
  const latest = useRef(onEscape);
  useLayoutEffect(() => {
    latest.current = onEscape;
  });
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    return openLayer(ref.current, () => latest.current(), atBottom);
  }, [ref, open, atBottom, content]);
};
