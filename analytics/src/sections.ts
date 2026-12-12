export type Section = "overview" | "errors" | "service" | "look";

export const PATHS: Record<Section, string> = {
  overview: "/dashboard",
  errors: "/dashboard/errors",
  service: "/dashboard/service",
  look: "/dashboard/look",
};
