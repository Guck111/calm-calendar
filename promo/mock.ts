import { exact, prefixes } from "promo-dictionary";
import { mockInvoke as realMockInvoke } from "../src/shared/api/mock";

const translate = (text: string): string => {
  if (text in exact) return exact[text];
  const prefix = Object.keys(prefixes).find((p) => text.startsWith(p));
  return prefix ? prefixes[prefix] + text.slice(prefix.length) : text;
};

const translateDeep = (value: unknown): unknown => {
  if (typeof value === "string") return translate(value);
  if (Array.isArray(value)) return value.map(translateDeep);
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, translateDeep(item)]));
  return value;
};

export const mockInvoke = async (cmd: string, args?: Record<string, unknown>) => translateDeep(await realMockInvoke(cmd, args));
