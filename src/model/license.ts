import { createStore } from "effector";

export type Tier = "ember" | "pro" | "team" | "business";

export const tierLabel = (tier: Tier): string => tier.toUpperCase();

export const $tier = createStore<Tier>("ember");
