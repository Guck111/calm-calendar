// Whole journeys: several steps in a row, as a person takes them, with Quit and a new start in between. Each ends with what
// is on screen after the start, what Google has and which changes it was asked for: nothing lost, nothing deleted that the
// person kept, nothing sent twice.
import type { Page } from "@playwright/test";
import type { en } from "@/shared/i18n/en";
import { calendarOf, type Desktop, eventIdOf, expect, isWrite, ME, test } from "./desktop";
import { blockOn, blocksByDay, command, dialog, eventBlock, undoLine } from "./fixtures";

type Dict = typeof en;

const moveByCommand = async (page: Page, t: Dict, title: string, text: string) => {
  await eventBlock(page, title).focus();
  await command(page, t, text);
};

const pressDelete = async (page: Page, t: Dict, title: string) => {
  await eventBlock(page, title).click();
  await dialog(page).getByRole("button", { name: t.editor.delete }).click();
};

const undo = (page: Page, t: Dict) => undoLine(page).getByRole("button", { name: t.editor.undo }).click();
const closeUndo = (page: Page, t: Dict) => undoLine(page).getByRole("button", { name: t.common.close }).click();

const rename = async (page: Page, t: Dict, title: string, to: string) => {
  await eventBlock(page, title).click();
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  await dialog(page).getByPlaceholder(t.editor.titlePlaceholder).fill(to);
  await dialog(page).getByRole("button", { name: t.common.save }).click();
  await expect(dialog(page)).toBeHidden();
};

const restart = async (desktop: Desktop): Promise<Page> => {
  await desktop.quit();
  return desktop.open();
};

// a journey starts the app up to four times
test.describe.configure({ timeout: 90_000 });

test.describe("an event deleted", () => {
  test("right after it was moved, then Quit: it is gone, and nothing else is", async ({ desktop, t }) => {
    const main = await desktop.open();
    const before = await desktop.titles(ME);
    // Google is slow with the move: the deletion has to wait for it
    const answer = desktop.hold((r) => r.method === "PATCH");
    await moveByCommand(main, t, "Dentist", t.commands.moveTomorrow);
    await blockOn(main, "Dentist", 12);
    await pressDelete(main, t, "Dentist");
    await expect(eventBlock(main, "Dentist")).toHaveCount(0);
    const quit = desktop.quit();
    // time enough for the deletion to overtake the move
    await desktop.quiet();
    expect(desktop.writes()).toEqual([]);
    answer();
    await quit;
    expect(desktop.writes()).toEqual(["PATCH p1", "DELETE p1"]);

    const again = await desktop.open();
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Dentist")).toHaveCount(0);
    expect(await desktop.titles(ME)).toEqual(before.filter((title) => title !== "Dentist"));
    expect(desktop.writes()).toEqual(["PATCH p1", "DELETE p1"]);
  });

  test("without a network goes from Google at the first start with one, once", async ({ desktop, t }) => {
    const main = await desktop.open();
    const before = await desktop.titles(ME);
    desktop.offline = true;
    await pressDelete(main, t, "Dentist");
    await closeUndo(main, t);
    const offline = await restart(desktop);
    await expect(eventBlock(offline, "Spanish class")).toBeVisible();
    expect(desktop.writes()).toEqual([]);
    await desktop.quit();

    desktop.offline = false;
    const online = await desktop.open();
    await expect.poll(() => desktop.writes()).toEqual(["DELETE p1"]);
    await expect(eventBlock(online, "Dentist")).toHaveCount(0);
    const later = await restart(desktop);
    await expect(eventBlock(later, "Spanish class")).toBeVisible();
    await expect(eventBlock(later, "Dentist")).toHaveCount(0);
    expect(desktop.writes()).toEqual(["DELETE p1"]);
    expect(await desktop.titles(ME)).toEqual(before.filter((title) => title !== "Dentist"));
  });

  test("and brought back with Undo, then renamed: it stays after a restart, and Google never heard of a deletion", async ({ desktop, t }) => {
    const main = await desktop.open();
    await pressDelete(main, t, "Dentist");
    await undo(main, t);
    await rename(main, t, "Dentist", "Dentist, bring the X-ray");
    const again = await restart(desktop);
    await expect(eventBlock(again, "Dentist, bring the X-ray")).toBeVisible();
    expect(desktop.writes()).toEqual(["PATCH p1"]);
    expect(await desktop.titles(ME)).toContain("Dentist, bring the X-ray");
  });

  test("without a network, then changed once there is one: the change counts, after a restart too", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await pressDelete(main, t, "Dentist");
    await closeUndo(main, t);
    await expect(eventBlock(main, "Dentist")).toBeVisible();
    // the person is quicker than the app, which asks for the calendars first and sends what waits after that
    const answer = desktop.hold((r) => r.path.endsWith("/calendarList"));
    desktop.offline = false;
    await main.getByRole("button", { name: t.toolbar.refresh }).click();
    await expect.poll(() => desktop.waiting).toBeGreaterThan(0);
    await moveByCommand(main, t, "Dentist", t.commands.hourLater);
    await expect.poll(() => desktop.writes()).toEqual(["PATCH p1"]);
    await expect(undoLine(main)).toContainText(t.editor.undoMoved("Dentist"));
    answer();
    await desktop.quiet();

    const again = await restart(desktop);
    await expect(await blockOn(again, "Dentist", 11)).toHaveAttribute("title", /^17:00–17:45 /);
    expect(desktop.writes()).toEqual(["PATCH p1"]);
  });

  test("with the app ended while Undo is shown: a deletion goes at the next start, one taken back does not", async ({ desktop, t }) => {
    const main = await desktop.open();
    await pressDelete(main, t, "Spanish class");
    await undo(main, t);
    await pressDelete(main, t, "Dentist");
    await expect(undoLine(main)).toContainText(t.editor.undoDeleted("Dentist"));
    await desktop.end();
    expect(desktop.writes()).toEqual([]);

    const again = await desktop.open();
    await expect.poll(() => desktop.writes()).toEqual(["DELETE p1"]);
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Dentist")).toHaveCount(0);
    expect(desktop.writes()).toEqual(["DELETE p1"]);
  });

  test("when the sign-in has expired goes after a new sign-in, once", async ({ desktop, t }) => {
    const main = await desktop.open();
    await pressDelete(main, t, "Dentist");
    await desktop.signInExpires();
    await closeUndo(main, t);
    await main.getByRole("button", { name: t.auth.signIn }).first().click();
    await expect.poll(() => desktop.writes()).toEqual(["DELETE p1"]);
    const again = await restart(desktop);
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Dentist")).toHaveCount(0);
    expect(desktop.writes()).toEqual(["DELETE p1"]);
  });
});

test.describe("a meeting between two accounts of the person", () => {
  const at = (hour: number) => `2026-11-12T${hour}:00:00.000Z`;
  /** where the meeting is in Google, by account */
  const starts = async (desktop: Desktop) => {
    const inBoth = await Promise.all([ME, "work"].map((calendar) => desktop.events(calendar)));
    return inBoth.map((events) => events.filter((e) => e.id === "shared1").map((e) => new Date(e.start.dateTime as string).toISOString()));
  };
  const emails = (desktop: Desktop) =>
    desktop.taken.filter((r) => isWrite(r) && eventIdOf(r) === "shared1")
      .map((r) => [r.method, calendarOf(r), Object.fromEntries(r.query ?? []).sendUpdates]);

  // 11:00 in Warsaw is 10:00 in UTC
  test.beforeEach(({ desktop }) => desktop.putSharedMeeting("shared1", "Budget with myself", at(10), at(11)));

  test("moved, then deleted, then Quit: it leaves both, and the guests get one email of each", async ({ desktop, t }) => {
    const main = await desktop.open();
    await moveByCommand(main, t, "Budget with myself", t.commands.hourLater);
    await expect(undoLine(main)).toContainText(t.editor.undoMoved("Budget with myself"));
    expect(await starts(desktop)).toEqual([[at(11)], [at(11)]]);
    await expect(main.locator("main button[title]").filter({ hasText: "Budget with myself" })).toHaveCount(1);
    await pressDelete(main, t, "Budget with myself");
    await desktop.quit();
    // sent by Quit, not by the next start
    expect(await starts(desktop)).toEqual([[], []]);

    const again = await desktop.open();
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Budget with myself")).toHaveCount(0);
    expect(await starts(desktop)).toEqual([[], []]);
    expect(emails(desktop)).toEqual([["PATCH", "work", "all"], ["DELETE", "work", "all"], ["DELETE", ME, undefined]]);
  });

  test("deleted without a network, brought back with Undo, then Quit: both keep it and nobody gets an email", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await pressDelete(main, t, "Budget with myself");
    await closeUndo(main, t);
    await expect(eventBlock(main, "Budget with myself")).toBeVisible();
    await pressDelete(main, t, "Budget with myself");
    await undo(main, t);
    await desktop.quit();

    desktop.offline = false;
    const again = await desktop.open();
    await expect(eventBlock(again, "Budget with myself")).toBeVisible();
    expect(await starts(desktop)).toEqual([[at(10)], [at(10)]]);
    expect(desktop.writes()).toEqual([]);
  });
});

test.describe("a series", () => {
  // every weekday 8:00 in Warsaw since 2 November
  test.beforeEach(({ desktop }) =>
    desktop.put(ME, {
      id: "swim",
      summary: "Swimming",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
      start: { dateTime: "2026-11-02T08:00:00+01:00", timeZone: "Europe/Warsaw" },
      end: { dateTime: "2026-11-02T08:30:00+01:00", timeZone: "Europe/Warsaw" },
    }));

  /** the days it is on screen, a day twice if it is there twice */
  const swims = async (page: Page) =>
    Object.entries(await blocksByDay(page)).flatMap(([day, titles]) => titles.filter((title) => title === "Swimming").map(() => day));
  /** the days in Google from 9 to 20 November, as "12 08:00 Swimming" */
  const swimsInGoogle = async (desktop: Desktop) =>
    (await desktop.events(ME))
      .filter(({ summary }) => summary?.startsWith("Swimming"))
      .map(({ start, summary }) => {
        // Warsaw is an hour ahead of UTC in November
        const local = new Date(Date.parse(start.dateTime as string) + 3_600_000).toISOString();
        return `${Number(local.slice(8, 10))} ${local.slice(11, 16)} ${summary}`;
      });
  const choose = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true }).click();
  const deleteDay = async (page: Page, t: Dict, day: number, scope: string) => {
    await (await blockOn(page, "Swimming", day)).click();
    await dialog(page).getByRole("button", { name: t.editor.delete }).click();
    await choose(page, scope);
    await expect(dialog(page)).toBeHidden();
  };

  test("one day renamed, then this and following moved: the days before stay, the renamed one keeps its name", async ({ desktop, t }) => {
    const main = await desktop.open();
    await (await blockOn(main, "Swimming", 12)).click();
    await dialog(main).getByRole("button", { name: t.editor.edit }).click();
    await dialog(main).getByPlaceholder(t.editor.titlePlaceholder).fill("Swimming with Ola");
    await choose(main, t.common.save);
    await choose(main, t.scope.this);
    await expect(dialog(main)).toBeHidden();
    await (await blockOn(main, "Swimming", 11)).click();
    await dialog(main).getByRole("button", { name: t.editor.edit }).click();
    await dialog(main).getByLabel(t.editor.startTime).fill("08:30");
    await dialog(main).getByLabel(t.editor.endTime).fill("09:00");
    await choose(main, t.common.save);
    await choose(main, t.scope.following);
    await expect(dialog(main)).toBeHidden();

    const again = await restart(desktop);
    await expect(await blockOn(again, "Swimming", 10)).toHaveAttribute("title", /^08:00–08:30 /);
    await expect(await blockOn(again, "Swimming", 11)).toHaveAttribute("title", /^08:30–09:00 /);
    await expect(await blockOn(again, "Swimming with Ola", 12)).toHaveAttribute("title", /^08:30–09:00 /);
    expect(await swims(again)).toEqual(["9", "10", "11", "13"]);
    expect(await swimsInGoogle(desktop)).toEqual([
      "9 08:00 Swimming", "10 08:00 Swimming", "11 08:30 Swimming", "12 08:30 Swimming with Ola", "13 08:30 Swimming",
      ...[16, 17, 18, 19, 20].map((day) => `${day} 08:30 Swimming`),
    ]);
    // the app makes up the id of the new series
    expect(desktop.writes().map((write) => write.replace(/[0-9a-f]{32}/, "made"))).toEqual([
      "PATCH swim_20261112T070000Z", "POST new", "PATCH made_20261112T073000Z", "PATCH swim",
    ]);
    await again.getByRole("button", { name: t.toolbar.forward }).click();
    await expect(await blockOn(again, "Swimming", 16)).toHaveAttribute("title", /^08:30–09:00 /);
  });

  test("one day deleted, then this and following deleted and taken back: only that day is gone", async ({ desktop, t }) => {
    const main = await desktop.open();
    await deleteDay(main, t, 12, t.scope.this);
    await deleteDay(main, t, 13, t.scope.following);
    await undo(main, t);
    const again = await restart(desktop);
    expect(await swims(again)).toEqual(["9", "10", "11", "13"]);
    expect(desktop.writes()).toEqual(["DELETE swim_20261112T070000Z"]);
    await again.getByRole("button", { name: t.toolbar.forward }).click();
    await blockOn(again, "Swimming", 16);
    await expect.poll(() => swims(again)).toEqual(["16", "17", "18", "19", "20"]);
    expect(await swimsInGoogle(desktop)).toEqual([9, 10, 11, 13, 16, 17, 18, 19, 20].map((day) => `${day} 08:00 Swimming`));
  });
});

test.describe("a new event", () => {
  const typeNew = async (page: Page, t: Dict, title: string) => {
    await page.locator("aside").getByRole("button", { name: t.sidebar.create }).click();
    const form = page.getByRole("dialog", { name: t.common.newEvent });
    await form.getByPlaceholder(t.editor.titlePlaceholder).fill(title);
    await form.getByLabel(t.common.description).fill("Tickets and hotel");
    return form;
  };
  const made = async (desktop: Desktop, title: string) =>
    (await Promise.all([ME, "work"].map((calendar) => desktop.titles(calendar)))).flat().filter((found) => found === title);

  test("the sign-in expires at Save: the text is there after a new sign-in, and one event is saved", async ({ desktop, t }) => {
    const main = await desktop.open();
    const form = await typeNew(main, t, "Plan the trip");
    await desktop.signInExpires();
    await form.getByRole("button", { name: t.common.save }).click();
    await main.getByRole("button", { name: t.auth.signIn }).first().click();
    await expect(form.getByPlaceholder(t.editor.titlePlaceholder)).toHaveValue("Plan the trip");
    await expect(form.getByLabel(t.common.description)).toHaveValue("Tickets and hotel");
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toBeHidden();
    const again = await restart(desktop);
    await expect(eventBlock(again, "Plan the trip")).toBeVisible();
    expect(await made(desktop, "Plan the trip")).toHaveLength(1);
  });

  test("typed right after the start, before the calendars came: it is saved to the calendar the form shows", async ({ desktop, t }) => {
    const calendarsCome = desktop.hold((r) => r.path.endsWith("/calendarList"));
    const main = await desktop.start();
    const form = await typeNew(main, t, "Plan the trip");
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form.getByRole("alert")).toHaveText(t.errors.noWritableCalendar);
    calendarsCome();
    await expect(form.getByRole("alert")).toHaveCount(0);
    await expect(form.getByRole("combobox", { name: t.common.calendar }).locator("option:checked")).toHaveText("Personal");
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toBeHidden();
    const again = await restart(desktop);
    await expect(eventBlock(again, "Plan the trip")).toBeVisible();
    expect((await desktop.titles(ME)).filter((title) => title === "Plan the trip")).toHaveLength(1);
    expect(desktop.writes()).toHaveLength(1);
  });

  test("the network goes before Google's answer to Save: saved again, it is there once", async ({ desktop, t }) => {
    const main = await desktop.open();
    const form = await typeNew(main, t, "Plan the trip");
    desktop.answerLost = isWrite;
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toContainText(t.errors.network);
    desktop.answerLost = () => false;
    await form.getByRole("button", { name: t.common.save }).click();
    await expect(form).toBeHidden();
    const again = await restart(desktop);
    await expect(eventBlock(again, "Plan the trip")).toBeVisible();
    expect(await made(desktop, "Plan the trip")).toHaveLength(1);
  });

  test("from quick add, moved, taken back, deleted, taken back: it is there once, at its first time", async ({ desktop, t }) => {
    const main = await desktop.open();
    await main.keyboard.press("n");
    await main.keyboard.type("Lunch with Kate tomorrow 13:00");
    await main.keyboard.press("Enter");
    await expect(await blockOn(main, "Lunch with Kate", 12)).toHaveAttribute("title", /^13:00–14:00 /);
    await moveByCommand(main, t, "Lunch with Kate", t.commands.hourLater);
    await expect(undoLine(main)).toContainText(t.editor.undoMoved("Lunch with Kate"));
    await undo(main, t);
    await expect.poll(() => desktop.changes().map((r) => r.method)).toEqual(["POST", "PATCH", "PATCH"]);
    await pressDelete(main, t, "Lunch with Kate");
    await undo(main, t);
    const again = await restart(desktop);
    await expect(await blockOn(again, "Lunch with Kate", 12)).toHaveAttribute("title", /^13:00–14:00 /);
    expect(await made(desktop, "Lunch with Kate")).toHaveLength(1);
    expect(desktop.changes().map((r) => r.method)).toEqual(["POST", "PATCH", "PATCH"]);
  });

  test("from the quick add window, deleted in the main one, then Quit: every window follows, and it does not come back", async ({ desktop, t }) => {
    const main = await desktop.open();
    const [widget, quick] = [await desktop.open("widget"), await desktop.open("quick")];
    await quick.getByRole("textbox").fill("Call the plumber 11:00");
    await quick.keyboard.press("Enter");
    await expect(eventBlock(main, "Call the plumber")).toBeVisible();
    const inWidget = (page: Page, title: string) => page.getByRole("button", { name: new RegExp(title) });
    await expect(inWidget(widget, "Call the plumber")).toBeVisible();
    await pressDelete(main, t, "Call the plumber");
    await expect(inWidget(widget, "Call the plumber")).toHaveCount(0);
    await desktop.quit();
    expect(desktop.changes().map((r) => r.method)).toEqual(["POST", "DELETE"]);

    const again = await desktop.open();
    const widgetAgain = await desktop.open("widget");
    await expect(inWidget(widgetAgain, "Design sync")).toBeVisible();
    await expect(inWidget(widgetAgain, "Call the plumber")).toHaveCount(0);
    await expect(eventBlock(again, "Call the plumber")).toHaveCount(0);
    expect(desktop.changes().map((r) => r.method)).toEqual(["POST", "DELETE"]);
  });
});
