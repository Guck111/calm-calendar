import type { MouseEvent } from "react";

/** For what closes a form: after the first click of a double one another form may be there, not seen yet */
export const firstClick = (act: () => void) => (e: MouseEvent) => {
  if (e.detail <= 1) act();
};
