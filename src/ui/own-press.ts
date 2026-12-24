// Enter and Space belong to the control where the press began. The browser gives the rest of a press to whatever has the
// focus by then: Enter that opens a card would also press the button the card puts the focus on, and a key held down
// would go on pressing in the new window. Everything until the key goes up is kept from another control.

import { isImeKey } from "@/shared/lib/ime";

/** by its place too: the name of a key an input method takes may be "Process" */
const isPress = (e: KeyboardEvent): boolean => e.key === "Enter" || e.key === " " || ["Enter", "NumpadEnter", "Space"].includes(e.code);

/** Follows the presses of this page until the returned function is called */
export const keepPresses = (): (() => void) => {
  /** null: this page has not seen the key go down */
  let began: EventTarget | null = null;
  const listening = new AbortController();
  // before the handlers of the page
  const early = { capture: true, signal: listening.signal };

  const keepFromOthers = (e: KeyboardEvent) => {
    if (e.target === began) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  window.addEventListener("keydown", (e) => {
    if (!isPress(e)) return;
    // held down since before this window came to the front it presses nothing here. The keys of an input method are its own
    if (e.repeat && !isImeKey(e)) keepFromOthers(e);
    else began = e.target;
  }, early);
  // The click of Enter, the new line and the sending of a form come from here. A character without its key goes through:
  // a program or an input method has typed it
  window.addEventListener("keypress", (e) => isPress(e) && began && keepFromOthers(e), early);
  window.addEventListener("keyup", (e) => {
    if (isPress(e)) began = null;
  }, early);
  // let go in another window, the key is not heard here; still held, it comes back as a repeat, which presses nothing.
  // Not `early`: the controls lose the focus too, and that is not the window's
  // Stryker disable next-line ObjectLiteral: once the others are gone nobody asks where the press began
  window.addEventListener("blur", () => (began = null), { signal: listening.signal });
  return () => listening.abort();
};
