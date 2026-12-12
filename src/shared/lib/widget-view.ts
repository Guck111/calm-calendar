import { broadcast } from "../api/bus";
import { readJson, writeJson } from "./storage";

const KEY = "calm.widgetCompact";

export type WidgetView = "full" | "compact";

export const readWidgetView = (): WidgetView => (readJson<unknown>(KEY, false) === true ? "compact" : "full");

export const saveWidgetView = (view: WidgetView): void => {
  writeJson(KEY, view === "compact");
  broadcast("widget-view-changed", view);
};
