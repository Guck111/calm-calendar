export type Section = "overview" | "errors" | "service";

export const PATHS: Record<Section, string> = { overview: "/dashboard", errors: "/dashboard/errors", service: "/dashboard/service" };
