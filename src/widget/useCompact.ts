import { useState } from "react";
import { readWidgetView, saveWidgetView } from "../shared/lib/widget-view";

/** compact or full: the corner button switches them, the choice is kept for the next start */
export const useCompact = (): [boolean, () => void] => {
  const [compact, setCompact] = useState(() => readWidgetView() === "compact");
  const toggle = () => {
    saveWidgetView(compact ? "full" : "compact");
    setCompact(!compact);
  };
  return [compact, toggle];
};
