import { broadcast } from "@/shared/api/bus";
import { readJson, writeJson } from "./storage";

export const WIDGET_VIEW_KEY = "calm.widgetCompact";

export type WidgetView = "full" | "compact";

export const readWidgetView = (): WidgetView => (readJson<unknown>(WIDGET_VIEW_KEY, false) === true ? "compact" : "full");

export const saveWidgetView = (view: WidgetView): void => {
  writeJson(WIDGET_VIEW_KEY, view === "compact");
  broadcast("widget-view-changed", view);
};
