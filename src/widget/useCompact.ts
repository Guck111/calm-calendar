import { useState } from "react";
import { readJson, writeJson } from "../shared/lib/storage";

const COMPACT_KEY = "calm.widgetCompact";

/** compact or full: the corner button switches them, the choice is kept for the next start */
export const useCompact = (): [boolean, () => void] => {
  const [compact, setCompact] = useState(() => readJson<unknown>(COMPACT_KEY, false) === true);
  const toggle = () => {
    writeJson(COMPACT_KEY, !compact);
    setCompact(!compact);
  };
  return [compact, toggle];
};
