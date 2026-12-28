// The steps the tests of whole journeys share (journeys.e2e.ts, deletions.e2e.ts).
import type { Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { calendarOf, type Desktop, eventIdOf, expect, ME } from "./desktop";
import { blockOn, blocksByDay, command, dialog, eventBlock, undoLine } from "./fixtures";

export type Dict = typeof en;

export const moveByCommand = async (page: Page, t: Dict, title: string, text: string) => {
  await eventBlock(page, title).focus();
  await command(page, t, text);
};

export const pressDelete = async (page: Page, t: Dict, title: string) => {
  await eventBlock(page, title).click();
  await dialog(page).getByRole("button", { name: t.editor.delete }).click();
};

export const undo = (page: Page, t: Dict) => undoLine(page).getByRole("button", { name: t.editor.undo }).click();
export const closeUndo = (page: Page, t: Dict) => undoLine(page).getByRole("button", { name: t.common.close }).click();

export const rename = async (page: Page, t: Dict, title: string, to: string) => {
  await eventBlock(page, title).click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  await dialog(page).getByPlaceholder(t.editor.titlePlaceholder).fill(to);
  await dialog(page).getByRole("button", { name: t.common.save }).click();
  await expect(dialog(page)).toBeHidden();
};

export const restart = async (desktop: Desktop): Promise<Page> => {
  await desktop.quit();
  return desktop.open();
};

/** a moment of Thursday 12 November; Warsaw is an hour ahead of UTC */
export const at = (hour: number) => `2026-11-12T${hour}:00:00.000Z`;
/** when a meeting starts in Google in the personal and in the work account */
export const starts = async (desktop: Desktop, id: string) => {
  const inBoth = await Promise.all([ME, "work"].map((calendar) => desktop.events(calendar)));
  return inBoth.map((events) => events.filter((e) => e.id === id).map((e) => new Date(e.start.dateTime as string).toISOString()));
};
/** the changes of a meeting Google was asked for, and who it was to write to about each */
export const emails = (desktop: Desktop, id: string, of = desktop.changes()) =>
  of.filter((r) => eventIdOf(r) === id)
    .map((r) => [r.method, calendarOf(r), Object.fromEntries(r.query ?? []).sendUpdates]);

/** a series: every weekday 8:00 in Warsaw since 2 November */
export const putSwimming = (desktop: Desktop) =>
  desktop.put(ME, {
    id: "swim",
    summary: "Swimming",
    recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
    start: { dateTime: "2026-11-02T08:00:00+01:00", timeZone: "Europe/Warsaw" },
    end: { dateTime: "2026-11-02T08:30:00+01:00", timeZone: "Europe/Warsaw" },
  });

/** the days it is on screen, a day twice if it is there twice */
export const swims = async (page: Page) =>
  Object.entries(await blocksByDay(page)).flatMap(([day, titles]) => titles.filter((title) => title === "Swimming").map(() => day));
/** the days in Google from 9 to 20 November, as "12 08:00 Swimming" */
export const swimsInGoogle = async (desktop: Desktop) =>
  (await desktop.events(ME))
    .filter(({ summary }) => summary?.startsWith("Swimming"))
    .map(({ start, summary }) => {
      // Warsaw is an hour ahead of UTC in November
      const local = new Date(Date.parse(start.dateTime as string) + 3_600_000).toISOString();
      return `${Number(local.slice(8, 10))} ${local.slice(11, 16)} ${summary}`;
    });
export const choose = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true }).click();
export const deleteDay = async (page: Page, t: Dict, day: number, scope: string) => {
  await (await blockOn(page, "Swimming", day)).click();
  await dialog(page).getByRole("button", { name: t.editor.delete }).click();
  await choose(page, scope);
  await expect(dialog(page)).toBeHidden();
};
