import type { MouseEvent } from "react";

const isSecond = (e: MouseEvent): boolean => e.detail > 1;

/** For the buttons that close a form: after the first click of a double one another form may be
 *  there, not seen yet. The second click does nothing, nor does it take the focus */
export const firstClick = (act?: () => void) => ({
  // the browser moves the focus at the press, before the click
  onMouseDown: (e: MouseEvent) => {
    if (isSecond(e)) e.preventDefault();
  },
  onClick: (e: MouseEvent) => {
    if (isSecond(e)) e.preventDefault();
    else act?.();
  },
});
