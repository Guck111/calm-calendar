import type { AuthStatus } from "./types";

export const DEMO = "demo";
export const isDemo = (status: AuthStatus | null) => status?.accounts[0]?.email === DEMO;

export let current: AuthStatus | null = null;
export const inDemo = () => isDemo(current);
export const isListed = (account: string): boolean =>
  Boolean(current?.accounts.some((a) => a.email.toLowerCase() === account.toLowerCase()));
/** the person took the account off; one whose sign-in expired is still there */
export const isRemoved = (account: string): boolean => current !== null && !isListed(account);
export const setCurrent = (status: AuthStatus | null) => {
  current = status;
};
