// The license tier shown next to the brand. Only the free tier exists until Pro is sold;
// the paid tiers will set this store, everything that shows the tier reads it.
import { createStore } from "effector";

export type Tier = "ember" | "pro" | "team" | "business";

/** tier names are brand words: not translated */
export const tierLabel = (tier: Tier): string => tier.toUpperCase();

export const $tier = createStore<Tier>("ember");
