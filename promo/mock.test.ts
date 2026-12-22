import { describe, expect, it } from "vitest";
import { setLang } from "../src/shared/i18n";

setLang("en");
const { mockInvoke } = await import("./mock");

type Item = { summary: string };

const events = async (method: string, query: [string, string][] = [], body?: unknown) =>
  mockInvoke("google_request", { account: "me@example.com", method, path: "/calendar/v3/calendars/me%40example.com/events", query, body });

const summaries = async (q?: string) => {
  const day = 24 * 3600_000;
  const range: [string, string][] = [
    ["timeMin", new Date(Date.now() - 30 * day).toISOString()],
    ["timeMax", new Date(Date.now() + 30 * day).toISOString()],
  ];
  const { items } = (await events("GET", q === undefined ? range : [...range, ["q", q]])) as { items: Item[] };
  return items.map((e) => e.summary);
};

describe("promo demo data in Japanese", () => {
  it("search finds an event by the title on screen", async () => {
    const found = await summaries("歯医者");
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(new Set(["歯医者"]));
  });

  it("search finds an event by a part of its location", async () => {
    expect(await summaries("ブルードア")).toContain("アンナとブランチ");
  });

  it("search for an absent text finds nothing", async () => {
    expect(await summaries("Dentist")).toEqual([]);
  });

  it.each(["constructor", "toString"])("keeps an event titled %s as it is", async (summary) => {
    const at = new Date().toISOString();
    await events("POST", [], { summary, start: { dateTime: at }, end: { dateTime: at } });
    expect(await summaries()).toContain(summary);
  });
});
