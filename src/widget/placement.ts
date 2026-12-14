type Span = { top: number; height: number };
type Frame = Span & { x: number };

/** Where the app left the widget and the edge it holds there: true until the person moves the window */
export type Held = { x: number; top: number; edge: "top" | "bottom"; at: number };

/** The bottom edge only for a widget clearly in the lower part: one that fills the screen hangs from its top edge */
const nearEdge = ({ top, height }: Span, area: Span): Pick<Held, "edge" | "at"> => {
  const gapAbove = top - area.top;
  const gapBelow = area.top + area.height - (top + height);
  return gapAbove - gapBelow > area.height / 10 ? { edge: "bottom", at: top + height } : { edge: "top", at: top };
};

/** Where the widget goes when its height changes: the edge it holds stays put, so a widget at the bottom grows up,
 *  and the widget stays inside the work area. The edge is chosen once and kept until the person moves the window,
 *  so a widget that grew and shrank again is back where it was */
export const resizedPlace = (widget: Frame, height: number, area: Span, held: Held | null): Held => {
  const { edge, at } = held && held.x === widget.x && held.top === widget.top ? held : nearEdge(widget, area);
  const top = edge === "bottom" ? at - height : at;
  return { x: widget.x, top: Math.max(area.top, Math.min(top, area.top + area.height - height)), edge, at };
};
