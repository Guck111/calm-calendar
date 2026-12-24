// Keys of an input method. Japanese, Chinese and other languages compose a word under the cursor: Enter confirms it, Esc
// takes it back, arrows and Tab choose another. The page hears these keys too, and must not act on them.

/** isComposing: the browser's word for a key inside a composition. 229 (VK_PROCESSKEY) is the code of a key the input
 *  method took; it stays when the browser says that the composition has just ended, as WebKit does before the Enter that
 *  confirms (developer.chrome.com/docs/modern-web-guidance/guides/forms/ime-safe-enter-submit) */
export const isImeKey = (e: KeyboardEvent): boolean =>
  // oxlint-disable-next-line typescript/no-deprecated -- nothing else tells the last Enter of a composition apart
  e.isComposing || e.keyCode === 229;

/** Keeps the keys of an input method from every handler of the page, those written later too. The listener has to be the
 *  first of the window but for those of ui/own-press.ts and ui/ChoiceGroup.tsx, which only look at these keys: it stops
 *  the event before the others, React's included. What the browser itself does with the key goes on.
 *  A form is not sent by such an Enter: the browser sends it on the keypress, and a key the input method took has none */
export const keepImeKeys = (): void =>
  window.addEventListener("keydown", (e) => isImeKey(e) && e.stopImmediatePropagation(), true);
