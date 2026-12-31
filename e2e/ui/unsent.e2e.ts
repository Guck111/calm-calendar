// The bar over the calendar and its list of what is not sent, as they are drawn: the journeys are in deletions.e2e.ts
import type { Locator, Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { contrast, dialog, look } from "./fixtures";
import { expect, ME, test } from "./desktop";

type Dict = typeof en;
const at = Date.UTC(2026, 10, 12, 18);
const record = (id: string, title: string, state: string, more: object = {}): [string, string] =>
  [id, JSON.stringify({ id, kind: "delete", scope: "this", before: { title, from: { at }, until: at + 3_600_000 }, copies: [{ calendarId: `${ME}\u0000primary`, id, state }], ...more })];

/** as they lie on the disk at a start: Google has refused some, and another one ended */
const opened = async (main: Page, t: Dict, records: [string, string][]) => {
  await main.evaluate((put) => {
    const { __TAURI_INTERNALS__: tauri } = window as unknown as { __TAURI_INTERNALS__: { invoke: (command: string, args: object) => Promise<unknown> } };
    return tauri.invoke("mine_write", { put, remove: [] });
  }, records);
  await main.reload();
  const show = main.getByRole("button", { name: t.unsent.show });
  await expect(show).toBeVisible();
  return show;
};
/** the colors come to rest a moment after a start */
const readable = (part: Locator) => expect.poll(() => contrast(part)).toBeGreaterThanOrEqual(4.5);
const BOTH = [record("r", "Yoga", "needs_you"), record("e", "Swimming", "waiting", { over: { at: Date.UTC(2026, 10, 11), why: "series" } })];

for (const style of ["calm", "classic", "paper", "obsidian", "showcase", "mono"])
  for (const theme of ["light", "dark"] as const)
    test.describe(`${style}, ${theme}`, () => {
      test.use({ storage: look(style, theme) });
      test("every word of the bar and of the list can be read", async ({ desktop, t }) => {
        const main = await desktop.open();
        const show = await opened(main, t, BOTH);
        const bar = main.getByRole("status").filter({ hasText: t.unsent.notSent("1") });
        for (const part of [bar.getByText(t.unsent.notSent("1")), bar.getByText(t.unsent.refusedNamed("Yoga")), show]) await readable(part);
        await show.click();
        const list = dialog(main);
        for (const part of [list.getByText("Yoga", { exact: true }), list.getByText(t.unsent.refused), list.getByRole("button", { name: /^Restore/ }), list.getByText(t.errors.deleteDroppedAsSeries("Swimming"))])
          await readable(part);
      });
    });

test("thirty rows and a long name stay in a small window, and the last one is reached", async ({ desktop, t }) => {
  const main = await desktop.open();
  const long = "A very long name of an event ".repeat(8) + "x".repeat(120);
  const show = await opened(main, t, Array.from({ length: 30 }, (_, i) => record(`r${i}`, i ? `Event ${i}` : long, "needs_you")));
  await main.setViewportSize({ width: 480, height: 420 });
  await show.click();
  const list = dialog(main);
  await expect(list.getByRole("listitem")).toHaveCount(30);
  const box = await list.boundingBox();
  expect(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 480 && box.y + box.height <= 420).toBe(true);
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await list.getByRole("button", { name: /^Restore: Event 29,/ }).click();
  await expect(list.getByRole("listitem")).toHaveCount(29);
});
