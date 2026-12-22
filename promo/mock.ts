import { exact, prefixes } from "promo-dictionary";
import { mockInvoke as realMockInvoke } from "../src/shared/api/mock";

const translate = (text: string): string => {
  if (Object.hasOwn(exact, text)) return exact[text];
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

const translatedInvoke = async (cmd: string, args?: Record<string, unknown>) => translateDeep(await realMockInvoke(cmd, args));

type Query = [string, string][];
type Item = { summary?: string; location?: string; description?: string };

export const mockInvoke = async (cmd: string, args?: Record<string, unknown>) => {
  const query = args?.query as Query | undefined;
  const search = query?.find(([key]) => key === "q")?.[1].toLowerCase();
  if (!search) return translatedInvoke(cmd, args);
  const found = (await translatedInvoke(cmd, { ...args, query: query?.filter(([key]) => key !== "q") })) as { items: Item[] };
  const matches = (e: Item) => [e.summary, e.location, e.description].join("\n").toLowerCase().includes(search);
  return { ...found, items: found.items.filter(matches) };
};
