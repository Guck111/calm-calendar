type Span = { top: number; height: number };

/** Where the widget's top edge goes when its height changes: the edge nearer to the screen's edge stays put,
 *  so a widget at the bottom grows up, and the widget stays inside the work area */
export const resizedTop = (widget: Span, height: number, area: Span): number => {
  if (height === widget.height) return widget.top;
  const gapAbove = widget.top - area.top;
  const gapBelow = area.top + area.height - (widget.top + widget.height);
  const top = gapBelow < gapAbove ? widget.top + widget.height - height : widget.top;
  return Math.max(area.top, Math.min(top, area.top + area.height - height));
};
