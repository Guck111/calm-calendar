// Events without a mouse. Event blocks in all views are buttons with data-event-key: Tab and Enter work by themselves.
// Here: arrows between blocks (nearest on screen), ↓/↑ — enter events, E — edit,
// Ctrl+D — duplicate, Delete — card asking to confirm deletion. After the card, focus returns to the event (ui/focus).
import { useUnit } from "effector-react";
import { useEffect } from "react";
import { eventKeyPressed, type EventKeyAction } from "@/model/keyboard";
import { nearest, type Direction } from "@/shared/lib/spatial";
import { eventElement } from "@/ui/eventElement";
import { isTyping } from "@/ui/isTyping";
import { isCovered } from "@/ui/layers";

const ARROWS: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** Visible event blocks of the current view, in document order */
const blocks = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>("main [data-event-key]")].filter((b) => {
    const r = b.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });

export const useEventKeys = (signedIn: boolean) => {
  const press = useUnit(eventKeyPressed);

  useEffect(() => {
    if (!signedIn) return;
    const onKey = (e: KeyboardEvent) => {
      // a card, a form or another window is open: the keys belong to it
      if (isCovered()) return;
      const mods = e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
      const el = eventElement(e.target);
      const key = el?.dataset.eventKey;

      if (!el || !key) {
        // no event selected: ↓ — first, ↑ — last
        if (mods || isTyping(e.target) || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
        const list = blocks();
        const target = e.key === "ArrowDown" ? list[0] : list[list.length - 1];
        if (target) {
          e.preventDefault();
          target.focus();
        }
        return;
      }

      const act = (action: EventKeyAction) => {
        e.preventDefault();
        press({ key, action });
      };
      const direction = ARROWS[e.key];
      if (direction && !mods) {
        e.preventDefault();
        const list = blocks();
        const boxes = list.map((b) => b.getBoundingClientRect());
        const from = boxes[list.indexOf(el)] ?? el.getBoundingClientRect();
        const to = nearest(from, boxes, direction);
        if (to) list[boxes.indexOf(to)]?.focus();
      } else if (e.code === "KeyE" && !mods) act("edit");
      else if (e.code === "KeyD" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) act("duplicate");
      else if (e.key === "Delete" && !mods) act("delete");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [signedIn, press]);
};
