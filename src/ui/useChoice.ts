// A line of input with a list under it, one row of which is chosen: the search and the command menu. The focus stays in
// the input, arrows move the choice, and a screen reader hears the chosen row through aria-activedescendant.
import { type KeyboardEvent, type MouseEvent } from "react";
import { useStateFor } from "./useStateFor";

const rowId = (list: string, i: number) => `${list}-${i}`;

/** text: what is in the input; another one starts from the first row again */
export const useChoice = (list: string, text: string, count: number) => {
  const [chosen, choose] = useStateFor<number>(() => text);
  const current = Math.min(chosen ?? 0, Math.max(0, count - 1));
  return {
    current,
    /** ↓ and ↑ go round the list */
    onArrow: (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      if (count === 0) return;
      const next = (current + (e.key === "ArrowDown" ? 1 : -1) + count) % count;
      choose(next);
      (document.getElementById(rowId(list, next)) as HTMLElement).scrollIntoView?.({ block: "nearest" });
    },
    /** id of the chosen row for aria-activedescendant */
    rowId: count > 0 ? rowId(list, current) : undefined,
    row: (i: number) => ({
      id: rowId(list, i),
      onMouseMove: () => choose(i),
      // the focus stays in the input
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
    }),
  };
};
