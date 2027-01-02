import type { MouseEvent } from "react";

/** For the buttons that close a form and for the page beside it: after the first click of a double one another form may be
 *  there, not seen yet. The second click does nothing, nor does it take the focus */
export const firstClick = (act?: () => void) => (e: MouseEvent) => {
  if (e.detail > 1) e.preventDefault();
  else act?.();
};
