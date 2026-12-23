// A line of input with a list under it, one row of which is chosen: the search and the command menu. The focus stays in
// the input, arrows move the choice, and a screen reader hears the chosen row through aria-activedescendant.
import { useState, type KeyboardEvent, type MouseEvent } from "react";

const rowId = (list: string, i: number) => `${list}-${i}`;

export const useChoice = (list: string, count: number) => {
  const [active, setActive] = useState(0);
  const current = Math.min(active, Math.max(0, count - 1));
  return {
    current,
    /** the first row again, for another text */
    restart: () => setActive(0),
    /** ↓ and ↑ go round the list */
    onArrow: (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      if (count === 0) return;
      const next = (current + (e.key === "ArrowDown" ? 1 : -1) + count) % count;
      setActive(next);
      (document.getElementById(rowId(list, next)) as HTMLElement).scrollIntoView?.({ block: "nearest" });
    },
    /** id of the chosen row for aria-activedescendant */
    rowId: count > 0 ? rowId(list, current) : undefined,
    row: (i: number) => ({
      id: rowId(list, i),
      onMouseMove: () => setActive(i),
      // the focus stays in the input
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
    }),
  };
};
