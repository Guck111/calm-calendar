// The keyboard's focus in a window, kept by one listener for every screen, so that no dialog or list has to do it itself:
// - Tab goes round inside the window on top (a dialog, or the side panel pulled out over the calendar);
// - when that window closes, the focus goes back to where it came from;
// - when what had the focus is gone (deleted, saved, folded away), the focus goes to what stood next to it. Left alone,
//   the browser drops it to the page: the next Tab starts anywhere, and a screen reader says nothing.
// Only after a key: with the mouse nothing moves.
import { isOnList, topWindow } from "./layers";
import { FIELD_POPUP } from "./useFieldPopup";

/** a window that holds the focus; the attribute is for one that is not a dialog */
const MODAL = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], [data-holds-focus]';
/** a window that opened by itself: what is typed elsewhere stays there */
const UNASKED = "[data-unasked]";
const STOPS = "button, a[href], input, select, textarea, summary, [tabindex]";
/** the view of the calendar, whose content is another after a turn of the page: nothing in it stands for what is gone */
const VIEW = "[data-focus-view]";
/** where the focus rests when nothing near is left */
const REST = "[data-focus-rest]";

/** One opening of a window, `from` where the focus was: the side panel stays in the page when it is closed, and the next
 *  time it opens from another place. null: opened with the mouse, or with the focus nowhere */
type Opening = { el: HTMLElement; from: Place | null };

type Place = {
  el: HTMLElement;
  parents: HTMLElement[];
  /** all that could have the focus then, in the order of the page */
  order: HTMLElement[];
  opening: Opening | null;
};

const isShown = (el: HTMLElement): boolean => el.isConnected && !el.closest("[inert]") && (el.checkVisibility?.({ visibilityProperty: true }) ?? !el.closest("[hidden]"));
/** on screen, and nothing can be done with it */
const isOff = (el: HTMLElement): boolean => el.matches(":disabled") && isShown(el);
const isStop = (el: HTMLElement): boolean => !el.matches(":disabled") && el.tabIndex >= 0 && isShown(el);
/** the focus may be given back to it: a stop of Tab, or where the focus rests */
const takesBack = (el: HTMLElement): boolean => isStop(el) || (el.matches(REST) && isShown(el));
const stopsIn = (root: ParentNode): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(STOPS)].filter(isStop);

/** the browser stops at a text that scrolls and has nothing to press */
const isScrolled = (el: HTMLElement): boolean =>
  el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY) && isShown(el) && stopsIn(el).length === 0;

/** Tab goes to the chosen one of the browser's own radio buttons only */
const isSkipped = (el: HTMLElement, all: HTMLElement[]): boolean =>
  el.matches("[type=radio][name]:not(:checked)") && all.some((other) => other.matches("[type=radio]:checked") && other.getAttribute("name") === el.getAttribute("name"));

const tabOrder = (modal: HTMLElement): HTMLElement[] => {
  const all = [...modal.querySelectorAll<HTMLElement>("*")].filter((el) => !el.closest(`[${FIELD_POPUP}]`) && ((el.matches(STOPS) && isStop(el)) || isScrolled(el)));
  return all.filter((el) => !isSkipped(el, all));
};

const isAfter = (el: Node, other: Node): boolean => (el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

const parentsOf = (el: HTMLElement): HTMLElement[] => {
  // Stryker disable next-line ArrayDeclaration: a text among the parents has nothing in it and is passed
  const parents: HTMLElement[] = [];
  for (let at = el.parentElement; at; at = at.parentElement) parents.push(at);
  return parents;
};

/** what stood after `el` in `parent`, else what stood before it, else the last of what came in its place; another page of
 *  the calendar does not stand for the one that was turned */
const nextTo = ({ el, order }: Place, parent: HTMLElement): HTMLElement | undefined => {
  const near = (stop: HTMLElement) => parent.contains(stop) && isStop(stop);
  return order.slice(order.indexOf(el) + 1).find(near) ?? order.filter(near).at(-1) ?? (parent.closest(VIEW) ? undefined : stopsIn(parent).at(-1));
};

/** an event moved to another day is drawn anew there */
const movedEvent = ({ el }: Place): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[data-event-key]")].find((other) => other.dataset.eventKey === el.dataset.eventKey && isStop(other));

/** the button that folds a part of the screen away, when it is folded */
const folding = (part: HTMLElement): HTMLElement | undefined =>
  isShown(part) ? undefined : [...document.querySelectorAll<HTMLElement>(`[aria-controls="${part.id}"]`)].find(isStop);

const standIn = (lost: Place): HTMLElement | null => {
  const moved = movedEvent(lost);
  if (moved) return moved;
  for (const parent of lost.parents) {
    // it stood next to the whole calendar, as "Undo" and the cards in the corner do: any event would be a stranger
    if (parent.querySelector(VIEW)) break;
    const near = folding(parent) ?? nextTo(lost, parent);
    if (near) return near;
    if (parent.matches(VIEW)) break;
  }
  return document.querySelector<HTMLElement>(REST);
};

/** a control whose own press turns it off for good, as the name of the month on screen */
const STAYS_OFF = "[data-stays-off]";
/** how long a control that is off is waited for: a save takes about that long */
const WAIT_MS = 3000;

/** instead: where the focus waits once it has taken long */
type Wait = { lost: Place; timer?: number; instead?: HTMLElement | null };

/** Follows the focus of this page until the returned function is called */
export const keepFocus = (): (() => void) => {
  let byKey = false;
  let last: Place | null = null;
  /** a control that is off for a while, as a line that is being saved is: it gets the focus back */
  let waiting: Wait | null = null;
  let frame = 0;
  // Stryker disable next-line ArrayDeclaration: a text among them is no window and is dropped
  let openings: Opening[] = [];

  const openingOf = (el: HTMLElement): Opening => {
    const known = openings.find((opening) => opening.el === el);
    if (known) return known;
    const opening = { el, from: byKey ? (last ?? waiting?.lost ?? null) : null };
    openings.push(opening);
    return opening;
  };

  const stopWaiting = () => {
    clearTimeout(waiting?.timer);
    waiting = null;
  };

  const onFocusIn = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    // the list of a field gives the focus back to it by itself
    if (el.closest(`[${FIELD_POPUP}]`)) return;
    const modal = el.closest<HTMLElement>(MODAL);
    const place = { el, parents: parentsOf(el), order: stopsIn(document), opening: modal && openingOf(modal) };
    if (el !== waiting?.instead) stopWaiting();
    last = place;
  };

  /** where the focus goes when `lost` is gone; null: nowhere, the window it was in was opened with the mouse */
  const successor = (lost: Place): HTMLElement | null => {
    if (!lost.opening || openings.includes(lost.opening)) return standIn(lost);
    const { from } = lost.opening;
    if (!from) return null;
    return takesBack(from.el) ? from.el : successor(from);
  };

  /** the same within reach: what is under the window on top is not */
  const reachable = (lost: Place): HTMLElement | null => {
    const next = successor(lost);
    const top = topWindow();
    return next && top && !top.contains(next) ? (tabOrder(top)[0] ?? null) : next;
  };

  const moveFrom = (lost: Place) => reachable(lost)?.focus();

  const waitFor = (lost: Place) => {
    const wait: Wait = { lost };
    wait.timer = window.setTimeout(() => {
      wait.instead = reachable(lost);
      wait.instead?.focus();
    }, WAIT_MS);
    waiting = wait;
  };

  /** the focus is on what is gone or off: also before the browser takes it away, which it does a little later */
  const follow = (lost: Place) => {
    const off = isOff(lost.el);
    if (isShown(lost.el) && !off) return;
    // forgotten after the mouse too: the next key must not move the focus for it
    last = null;
    if (!byKey) return;
    if (off && !lost.el.matches(STAYS_OFF)) waitFor(lost);
    else moveFrom(lost);
  };

  const check = () => {
    openings = openings.filter(({ el }) => isOnList(el));
    if (waiting && !isOff(waiting.lost.el)) {
      const { lost } = waiting;
      stopWaiting();
      if (isStop(lost.el)) lost.el.focus();
      else moveFrom(lost);
    }
    const modal = topWindow();
    if (modal && !openings.some(({ el }) => el === modal)) {
      openingOf(modal);
      if (byKey && !modal.matches(UNASKED) && !modal.contains(document.activeElement)) tabOrder(modal)[0]?.focus();
    }
    if (last) follow(last);
  };

  // two frames: a component that knows better where the focus goes puts it there first
  const checkSoon = () => {
    // Stryker disable next-line ConditionalExpression: one check for many changes only saves work
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        frame = 0;
        check();
      });
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const modal = topWindow();
    if (!modal) return;
    const stops = tabOrder(modal);
    const from = document.activeElement ?? document.body;
    const ahead = modal.contains(from) && stops.some((stop) => stop !== from && isAfter(from, stop) !== e.shiftKey);
    if (ahead) return;
    e.preventDefault();
    stops.at(e.shiftKey ? -1 : 0)?.focus();
  };

  const observer = new MutationObserver(checkSoon);
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "hidden", "disabled", "inert", "data-holds-focus"] });
  const listening = new AbortController();
  const { signal } = listening;
  // before a handler that keeps the event to itself
  const early = { capture: true, signal };
  const onAnyKey = () => {
    byKey = true;
    // let go on purpose, as the search is by Esc: the focus is nowhere, and nothing brings it back there
    if (last && document.activeElement === document.body && isStop(last.el)) last = null;
    // the person goes on from where the focus waits
    if (waiting?.instead) stopWaiting();
  };
  const onPointer = () => {
    byKey = false;
    stopWaiting();
  };
  window.addEventListener("keydown", onAnyKey, early);
  window.addEventListener("pointerdown", onPointer, early);
  // a screen reader presses a button with a click of its own, without a key
  window.addEventListener("click", (e) => e.detail === 0 && onAnyKey(), early);
  // after the handlers of the page: the list of a field gives the focus back before Tab goes on from it
  const late = { signal };
  window.addEventListener("keydown", onKeyDown, late);
  document.addEventListener("focusin", onFocusIn, late);
  return () => {
    observer.disconnect();
    listening.abort();
    cancelAnimationFrame(frame);
    stopWaiting();
  };
};
