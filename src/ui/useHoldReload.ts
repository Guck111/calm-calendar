import { useEffect } from "react";
import { holdReload } from "../shared/lib/reload";

export const useHoldReload = (hold: boolean): void => useEffect(() => (hold ? holdReload() : undefined), [hold]);
