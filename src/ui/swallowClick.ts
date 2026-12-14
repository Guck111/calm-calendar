/** The click that ends a drag must not open the task or create an event under the pointer */
export const swallowNextClick = () => {
  const swallow = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  // no click came (the button went up outside the window): the next real one must work
  window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
};

/** The same for a drag cancelled while the button is still down */
export const swallowClickOfRelease = () => {
  const over = new AbortController();
  const { signal } = over;
  const release = (e: Event) => {
    over.abort();
    if (e.type === "pointerup") swallowNextClick();
  };
  // a new press means the release was lost
  for (const type of ["pointerup", "pointercancel", "pointerdown"]) window.addEventListener(type, release, { signal });
};
