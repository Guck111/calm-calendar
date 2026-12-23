/** Focused event block (or one containing focus) */
export const eventElement = (target: EventTarget | null): HTMLElement | null =>
  target instanceof Element ? target.closest<HTMLElement>("[data-event-key]") : null;
