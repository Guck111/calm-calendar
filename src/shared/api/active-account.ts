import type { AuthStatus } from "./types";

export const DEMO = "demo";
export const isDemo = (status: AuthStatus | null) => status?.accounts[0]?.email === DEMO;

export let current: AuthStatus | null = null;
export const inDemo = () => isDemo(current);
export const setCurrent = (status: AuthStatus) => {
  current = status;
};
