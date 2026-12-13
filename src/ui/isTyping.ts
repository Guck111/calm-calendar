// Whether a key belongs to what the person is typing or choosing, and app shortcuts should leave it alone
import { inFieldPopup } from "./useFieldPopup";

/** A text field, a list or an editable text, or the list and calendar of a time or date field */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || inFieldPopup(target));
