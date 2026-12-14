import { useLayoutEffect, useRef, useState } from "react";
import { lineRoom, type LineRoom } from "../shared/lib/month";

/** Reports how many lines a cell of the grid holds, now and whenever the grid or the style changes its sizes */
const watchCells = (grid: HTMLElement, report: (room: LineRoom) => void) => {
  const measure = () => {
    const cell = grid.firstElementChild!;
    const number = cell.querySelector("button")!;
    const style = getComputedStyle(cell);
    const px = (name: string) => parseFloat(style.getPropertyValue(name));
    const floor = cell.getBoundingClientRect().bottom - px("border-bottom-width");
    const top = number.getBoundingClientRect().bottom + parseFloat(getComputedStyle(number).marginBottom);
    report(lineRoom({ free: floor - top, line: px("--month-line"), gap: px("row-gap"), more: px("--month-more") }));
  };
  measure();
  const resized = new ResizeObserver(measure);
  resized.observe(grid);
  const restyled = new MutationObserver(measure);
  restyled.observe(document.documentElement, { attributes: true });
  return () => {
    resized.disconnect();
    restyled.disconnect();
  };
};

/** How many lines the days of the month grid hold: by the height of its cells and the sizes of the style */
export const useLineRoom = () => {
  const ref = useRef<HTMLDivElement>(null);
  const [whole, setWhole] = useState(0);
  const [beforeMore, setBeforeMore] = useState(0);
  const report = (room: LineRoom) => {
    setWhole(room.whole);
    setBeforeMore(room.beforeMore);
  };
  // Stryker disable next-line ArrayDeclaration: any constant list watches once and cleans up only on unmount
  useLayoutEffect(() => watchCells(ref.current!, report), []);
  return { ref, room: { whole, beforeMore } };
};
