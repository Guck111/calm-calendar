// Radio buttons and tabs drawn by the app: one of a group is chosen, Tab stops at it once, the arrows, Home and End go
// through the group and choose at once, as the browser's own radio buttons do.
import { type ComponentPropsWithRef, type KeyboardEvent, useRef } from "react";
import { isRtl } from "@/shared/i18n";
import { isCovered } from "./layers";

// How the focus comes to a group: by Tab, or by itself, when a window over the page closes or the person comes back from
// another program. The press before says it.
let before: Event | undefined;
const byTab = () => before instanceof KeyboardEvent && before.key === "Tab" && !before.altKey;
// also a key its handler keeps to itself, as Esc of a window
window.addEventListener("keydown", (e) => (before = e), true);
window.addEventListener("pointerdown", (e) => (before = e));

/** for each button of the group */
export const choice = (role: "radio" | "tab", chosen: boolean) => ({
  role,
  [role === "tab" ? "aria-selected" : "aria-checked"]: chosen,
  tabIndex: chosen ? 0 : -1,
});

const onArrows = (e: KeyboardEvent<HTMLElement>) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')];
  const at = items.indexOf(e.target as HTMLElement);
  const right = isRtl() ? -1 : 1;
  const places: Record<string, number> = {
    ArrowDown: at + 1,
    ArrowUp: at - 1,
    ArrowRight: at + right,
    ArrowLeft: at - right,
    Home: 0,
    End: -1,
  };
  if (!(e.key in places)) return;
  // the calendar's own arrows stay out of it
  e.preventDefault();
  e.stopPropagation();
  const next = items.at(places[e.key] % items.length) as HTMLElement;
  next.focus();
  next.click();
};

type Props = ComponentPropsWithRef<"div"> & { role: "radiogroup" | "tablist"; "aria-label": string };

export const ChoiceGroup = (props: Props) => {
  // a view or a list chosen with the mouse leaves the arrows to the weeks until Tab; in a window there is nothing else for them
  const byMouse = useRef(false);
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the role is in the props; the focus is on the buttons, the group only hears their keys
    <div
      {...props}
      onPointerDown={(e) => {
        // a press between the buttons leaves the focus where it was
        const button = (e.target as Element).closest('[role="radio"], [role="tab"]');
        byMouse.current = button !== null && !isCovered() && !e.currentTarget.closest('[role="dialog"]');
      }}
      onFocus={() => {
        if (byTab()) byMouse.current = false;
      }}
      onKeyDown={(e) => !byMouse.current && onArrows(e)}
    />
  );
};
