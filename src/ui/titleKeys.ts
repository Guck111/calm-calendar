import { useUnit } from "effector-react";
import type { KeyboardEvent } from "react";
import { undoClicked } from "@/model/undo-bar";
import { $isUntouched } from "@/model/waiting-drafts";

/** The keys of the title of a form: the focus is there as the form opens, maybe by itself, under keys pressed for what was
 *  there before */
export const useTitleKeys = () => {
  const [isUntouched, undo] = useUnit([$isUntouched, undoClicked]);
  return (e: KeyboardEvent) => {
    // a held Enter has saved the form before this one
    if (e.key === "Enter" && e.repeat) e.preventDefault();
    // nothing typed here to undo: it is for the event that was deleted
    if (isUntouched && e.code === "KeyZ" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) undo();
  };
};
