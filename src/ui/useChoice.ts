// A line of input with a list under it, one row of which is chosen: the search and the command menu. The focus stays in
// the input, arrows move the choice, and a screen reader hears the chosen row through aria-activedescendant.
import { type KeyboardEvent, type MouseEvent } from "react";
import { useStateFor } from "./useStateFor";

const rowId = (list: string, i: number) => `${list}-${i}`;

/** text: what is in the input; another one starts from the first row again. keys: of the rows. The choice is remembered by
 *  the key: a late answer that puts rows above the chosen one does not change it */
export const useChoice = (list: string, text: string, keys: string[]) => {
  const [chosen, choose] = useStateFor<string>(() => text);
  const count = keys.length;
  // the first one when none is chosen, or the chosen one is gone
  const current = Math.max(0, keys.findIndex((key) => key === chosen));
  return {
    current,
    /** ↓ and ↑ go round the list */
    onArrow: (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      if (count === 0) return;
      const next = (current + (e.key === "ArrowDown" ? 1 : -1) + count) % count;
      choose(keys[next]);
      (document.getElementById(rowId(list, next)) as HTMLElement).scrollIntoView?.({ block: "nearest" });
    },
    /** id of the chosen row for aria-activedescendant */
    rowId: count > 0 ? rowId(list, current) : undefined,
    row: (i: number) => ({
      id: rowId(list, i),
      onMouseMove: () => choose(keys[i]),
      // the focus stays in the input
      onMouseDown: (e: MouseEvent) => e.preventDefault(),
    }),
  };
};
