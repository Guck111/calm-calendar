// Whole journeys of a deletion that meets something else on its way: a change by a colleague, another deletion, a sign-out,
// Google that does not answer. Each ends after a new start with what Google has, what it was asked for and what is on screen.
// What is deleted is on no screen until it has gone, or until it is seen that it goes no more.
import type { Page } from "@playwright/test";
import { type Desktop, expect, ME, test, WORK } from "./desktop";
import { blockOn, dialog, eventBlock, undoLine } from "./fixtures";
import { at, choose, closeUndo, deleteDay, type Dict, emails, moveByCommand, pressDelete, putSwimming, restart, starts, swims, swimsInGoogle, undo } from "./journey-steps";

// a journey starts the app up to four times
test.describe.configure({ timeout: 90_000 });

const refresh = (page: Page, t: Dict) => page.getByRole("button", { name: t.toolbar.refresh }).click();

const signOut = async (page: Page, t: Dict, account: string) => {
  await page.getByTitle(t.accounts.signOutTitle(account)).click();
  await page.getByRole("button", { name: t.accounts.confirmSignOut }).click();
};

test.describe("an event deleted", () => {
  const ANNA = { email: "anna@example.com", responseStatus: "accepted" };
  const ORGANIZER = { email: ME, self: true, organizer: true, responseStatus: "accepted" };
  const putReview = (desktop: Desktop, more = {}) =>
    desktop.put(ME, { id: "review", summary: "Budget review", start: { dateTime: at(10) }, end: { dateTime: at(11) }, organizer: { email: ME, self: true }, ...more });

  test("without a network while a colleague moves it to another day: it is gone once there is one, with one email", async ({ desktop, t }) => {
    await putReview(desktop, { attendees: [ORGANIZER, ANNA] });
    const main = await desktop.open();
    desktop.offline = true;
    await pressDelete(main, t, "Budget review");
    await closeUndo(main, t);
    await refresh(main, t);
    const offline = await restart(desktop);
    await expect(eventBlock(offline, "Spanish class")).toBeVisible();
    await expect(eventBlock(offline, "Budget review")).toHaveCount(0);
    await desktop.change(ME, "review", { start: { dateTime: "2026-11-13T13:00:00.000Z" }, end: { dateTime: "2026-11-13T14:00:00.000Z" } });
    desktop.offline = false;
    await refresh(offline, t);
    await expect.poll(() => desktop.writes()).toEqual(["DELETE review"]);
    await expect(eventBlock(offline, "Budget review")).toHaveCount(0);

    const again = await restart(desktop);
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Budget review")).toHaveCount(0);
    expect(await desktop.titles(ME)).not.toContain("Budget review");
    expect(emails(desktop, "review")).toEqual([["DELETE", ME, "all"]]);
    expect(desktop.writes()).toEqual(["DELETE review"]);
  });

  test("without a network, and made a weekly one on another device: it stays in every window with all its days, and is not deleted later, made a single one again", async ({ desktop, t }) => {
    await putReview(desktop);
    const main = await desktop.open();
    const widget = await desktop.open("widget");
    desktop.offline = true;
    await pressDelete(main, t, "Budget review");
    await closeUndo(main, t);
    await desktop.change(ME, "review", { recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TH"] });
    desktop.offline = false;
    await refresh(main, t);
    await expect(main.getByText(t.errors.deleteDroppedAsSeries("Budget review"))).toBeVisible();
    await expect(eventBlock(main, "Budget review")).toBeVisible();
    await expect(widget.getByRole("button", { name: /Budget review/ })).toBeVisible();
    await main.getByRole("button", { name: t.toolbar.forward }).click();
    await blockOn(main, "Budget review", 19);

    await desktop.change(ME, "review", { recurrence: null });
    const again = await restart(desktop);
    await blockOn(again, "Budget review", 12);
    expect((await desktop.titles(ME)).filter((title) => title === "Budget review")).toHaveLength(1);
    expect(desktop.writes()).toEqual([]);
  });

  test("after a move, with a guest added in Google meanwhile, then Quit: it is gone, and the guest gets an email of each", async ({ desktop, t }) => {
    await putReview(desktop);
    const main = await desktop.open();
    await desktop.change(ME, "review", { attendees: [ORGANIZER, ANNA] });
    await moveByCommand(main, t, "Budget review", t.commands.hourLater);
    await expect(undoLine(main)).toContainText(t.editor.undoMoved("Budget review"));
    expect((await desktop.events(ME)).find((e) => e.id === "review")).toMatchObject({ attendees: [ORGANIZER, ANNA] });
    await pressDelete(main, t, "Budget review");
    await desktop.quit();
    // sent by then, not by the next start
    const both = [["PATCH", ME, "all"], ["DELETE", ME, "all"]];
    expect(emails(desktop, "review")).toEqual(both);
    const again = await desktop.open();
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Budget review")).toHaveCount(0);
    expect(await desktop.titles(ME)).not.toContain("Budget review");
    expect(emails(desktop, "review")).toEqual(both);
  });

  // the event, then its own reminder, which Google drops at the move
  const saved = ["POST p1", "PATCH p1"];
  for (const network of [true, false]) {
    test(`right after it was saved to another calendar, ${network ? "" : "without a network, "}then Quit: neither calendar has it`, async ({ desktop, t }) => {
      const main = await desktop.open();
      const before = await desktop.titles(ME);
      await eventBlock(main, "Dentist").click();
      await dialog(main).getByRole("button", { name: t.editor.edit }).click();
      await dialog(main).getByRole("combobox", { name: t.common.calendar }).selectOption({ label: "Fitness" });
      await choose(main, t.common.save);
      await expect(dialog(main)).toBeHidden();
      if (!network) {
        // the calendars are read again after the save
        await desktop.quiet();
        desktop.offline = true;
      }
      await pressDelete(main, t, "Dentist");
      await desktop.quit();
      expect(desktop.writes()).toEqual(network ? [...saved, "DELETE p1"] : saved);

      desktop.offline = false;
      const again = await desktop.open();
      await expect.poll(() => desktop.writes()).toEqual([...saved, "DELETE p1"]);
      await expect(eventBlock(again, "Spanish class")).toBeVisible();
      await expect(eventBlock(again, "Dentist")).toHaveCount(0);
      expect(await desktop.titles(ME)).toEqual(before.filter((title) => title !== "Dentist"));
      expect(await desktop.titles("fitness")).not.toContain("Dentist");
      expect(desktop.writes(desktop.accepted())).toEqual([...saved, "DELETE p1"]);
    });
  }

  for (const gone of ["network", "app"]) {
    test(`before the calendar it was saved to is read again, with the ${gone} gone at once: neither calendar has it`, async ({ desktop, t }) => {
      const main = await desktop.open();
      await eventBlock(main, "Dentist").click();
      await dialog(main).getByRole("button", { name: t.editor.edit }).click();
      await dialog(main).getByRole("combobox", { name: t.common.calendar }).selectOption({ label: "Fitness" });
      const answer = desktop.hold((r) => r.method === "GET" && r.path.endsWith("/fitness/events"));
      await choose(main, t.common.save);
      await expect(dialog(main)).toBeHidden();
      await expect.poll(() => desktop.waiting).toBeGreaterThan(0);
      desktop.offline = gone === "network";
      await pressDelete(main, t, "Dentist");
      await expect(undoLine(main)).toContainText(t.editor.undoDeleted("Dentist"));
      if (gone === "network") await desktop.quit();
      else await desktop.end();
      answer();

      desktop.offline = false;
      const again = await desktop.open();
      await expect(eventBlock(again, "Spanish class")).toBeVisible();
      await expect.poll(() => desktop.titles("fitness")).not.toContain("Dentist");
      await expect(eventBlock(again, "Dentist")).toHaveCount(0);
      expect(await desktop.titles(ME)).not.toContain("Dentist");
      expect(desktop.writes(desktop.accepted())).toEqual([...saved, "DELETE p1"]);
    });
  }

  test("without a network, then a sign-out: the person is asked, stays once, and signed out keeps the event in Google", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await pressDelete(main, t, "Dentist");
    await closeUndo(main, t);
    await signOut(main, t, ME);
    const question = main.getByRole("alertdialog", { name: t.accounts.signOutTitle(ME) });
    await expect(question).toContainText(t.accounts.unsentAtSignOut("Dentist"));
    await expect(question.getByRole("button", { name: t.accounts.staySignedIn })).toBeFocused();
    await main.keyboard.press("Escape");
    await expect(question).toBeHidden();
    await expect(eventBlock(main, "Spanish class")).toBeVisible();
    await expect(eventBlock(main, "Dentist")).toHaveCount(0);

    await signOut(main, t, ME);
    await question.getByRole("button", { name: t.accounts.signOutAndLose }).click();
    await expect(eventBlock(main, "Spanish class")).toHaveCount(0);
    desktop.offline = false;
    await main.getByRole("button", { name: t.accounts.add }).click();
    await expect(eventBlock(main, "Dentist")).toBeVisible();
    const again = await restart(desktop);
    await expect(eventBlock(again, "Dentist")).toBeVisible();
    expect(desktop.writes()).toEqual([]);
  });

  test("the bar over the calendar tells of it, and its list gives it back by keyboard", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    for (const title of ["Dentist", "Spanish class"]) {
      await pressDelete(main, t, title);
      await closeUndo(main, t);
    }
    const bar = main.getByRole("status").filter({ hasText: t.unsent.notSent("2") });
    await bar.getByRole("button", { name: t.unsent.show }).press("Enter");
    const list = main.getByRole("dialog", { name: t.unsent.title });
    await expect(list.getByRole("listitem")).toHaveText([/^Dentist.*Waiting for the network/, /^Spanish class.*Waiting for the network/]);
    await list.getByRole("button", { name: /^Restore: Dentist/ }).press("Enter");
    await expect(eventBlock(main, "Dentist")).toBeVisible();
    await expect(list.getByRole("button", { name: /^Restore: Spanish class/ })).toBeFocused();
    await main.keyboard.press("Enter");
    await expect(list).toBeHidden();
    await expect(eventBlock(main, "Spanish class")).toBeVisible();
    await expect(main.getByText(t.unsent.notSent("1"))).toBeHidden();
    await expect.poll(() => main.evaluate(() => document.activeElement !== document.body)).toBe(true);
    desktop.offline = false;
    await restart(desktop);
    expect(desktop.writes()).toEqual([]);
  });

  test("the bar is hidden by keyboard: the focus stays in the page, and what waits goes once the network is back", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await pressDelete(main, t, "Dentist");
    await closeUndo(main, t);
    await main.getByRole("button", { name: `${t.common.close}: ${t.unsent.notSent("1")}` }).press("Enter");
    await expect(main.getByRole("button", { name: t.unsent.show })).toBeHidden();
    await expect.poll(() => main.evaluate(() => document.activeElement !== document.body)).toBe(true);
    await expect(eventBlock(main, "Dentist")).toHaveCount(0);
    desktop.offline = false;
    await main.getByRole("button", { name: t.toolbar.refresh }).click();
    await expect.poll(() => desktop.writes().length).toBe(1);
  });

  test("then the account signed out and in again: it does not come back", async ({ desktop, t }) => {
    const main = await desktop.open();
    await pressDelete(main, t, "Dentist");
    await signOut(main, t, ME);
    await expect(eventBlock(main, "Spanish class")).toHaveCount(0);
    expect(desktop.writes()).toEqual(["DELETE p1"]);
    await main.getByRole("button", { name: t.accounts.add }).click();
    await expect(eventBlock(main, "Spanish class")).toBeVisible();
    await expect(eventBlock(main, "Dentist")).toHaveCount(0);

    const again = await restart(desktop);
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Dentist")).toHaveCount(0);
    expect(desktop.writes()).toEqual(["DELETE p1"]);
  });

  for (const network of [true, false]) {
    test(`after another one, ${network ? "" : "without a network, "}and only the second taken back, then Quit: the first is gone, the second stays`, async ({ desktop, t }) => {
      const main = await desktop.open();
      const before = await desktop.titles(ME);
      desktop.offline = !network;
      await pressDelete(main, t, "Dentist");
      await pressDelete(main, t, "Spanish class");
      await expect(undoLine(main)).toContainText(t.editor.undoDeleted("Spanish class"));
      await undo(main, t);
      await desktop.quit();
      expect(desktop.writes()).toEqual(network ? ["DELETE p1"] : []);

      desktop.offline = false;
      const again = await desktop.open();
      await expect.poll(() => desktop.writes()).toEqual(["DELETE p1"]);
      await expect(eventBlock(again, "Spanish class")).toBeVisible();
      await expect(eventBlock(again, "Dentist")).toHaveCount(0);
      expect(await desktop.titles(ME)).toEqual(before.filter((title) => title !== "Dentist"));
      expect(desktop.writes()).toEqual(["DELETE p1"]);
    });
  }

  test("while Google refuses too many requests, then Quit: it stays off the screen and goes once the pause is over", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.limited.add(ME);
    await pressDelete(main, t, "Dentist");
    await closeUndo(main, t);
    await expect.poll(() => desktop.refusals("p1")).toHaveLength(1);
    await desktop.quiet();
    await expect(eventBlock(main, "Dentist")).toHaveCount(0);
    const paused = await restart(desktop);
    await expect(eventBlock(paused, "Team standup")).toBeVisible();
    await expect(eventBlock(paused, "Dentist")).toHaveCount(0);
    expect(await desktop.titles(ME)).toContain("Dentist");
    // at most one more try at the start, not one after another
    expect(desktop.refusals("p1").length).toBeLessThanOrEqual(2);
    expect(desktop.writes()).toEqual([]);

    desktop.limited.clear();
    await expect.poll(() => desktop.writes(desktop.accepted())).toEqual(["DELETE p1"]);
    const again = await restart(desktop);
    await expect(eventBlock(again, "Spanish class")).toBeVisible();
    await expect(eventBlock(again, "Dentist")).toHaveCount(0);
    expect(await desktop.titles(ME)).not.toContain("Dentist");
    expect(desktop.writes(desktop.accepted())).toEqual(["DELETE p1"]);
  });
});

test.describe("a meeting between two accounts of the person, deleted", () => {
  test.beforeEach(({ desktop }) => desktop.putSharedMeeting("shared1", "Budget with myself", at(10), at(11)));

  for (const [silent, whose] of [[WORK, "the organizer's"], [ME, "the guest's"]]) {
    test(`while ${whose} account is silent, then Quit: it leaves both once that one answers, with one email`, async ({ desktop, t }) => {
      const main = await desktop.open();
      desktop.silent.add(silent);
      await pressDelete(main, t, "Budget with myself");
      await closeUndo(main, t);
      await desktop.quiet();
      await restart(desktop);
      await desktop.quit();
      expect(desktop.refusals("shared1").map((r) => r.account)).toContain(silent);
      expect(desktop.changes().filter((r) => r.account === silent)).toEqual([]);

      desktop.silent.clear();
      const again = await desktop.open();
      await expect.poll(() => starts(desktop, "shared1")).toEqual([[], []]);
      await expect(eventBlock(again, "Spanish class")).toBeVisible();
      await expect(eventBlock(again, "Budget with myself")).toHaveCount(0);
      const later = await restart(desktop);
      await expect(eventBlock(later, "Spanish class")).toBeVisible();
      await expect(eventBlock(later, "Budget with myself")).toHaveCount(0);
      expect(await starts(desktop, "shared1")).toEqual([[], []]);
      expect(emails(desktop, "shared1", desktop.accepted()).filter(([, , to]) => to)).toEqual([["DELETE", "work", "all"]]);
    });
  }
});

test.describe("a series", () => {
  test.beforeEach(({ desktop }) => putSwimming(desktop));

  const EIGHT = (days: number[]) => days.map((day) => `${day} 08:00 Swimming`);

  /** the series on both weeks after a new start */
  const expectDays = async (page: Page, t: Dict, thisWeek: number[], next: number[]) => {
    await expect(eventBlock(page, "Spanish class")).toBeVisible();
    await expect.poll(() => swims(page)).toEqual(thisWeek.map(String));
    await page.getByRole("button", { name: t.toolbar.forward }).click();
    await expect(eventBlock(page, "Team standup")).toBeVisible();
    await expect.poll(() => swims(page)).toEqual(next.map(String));
  };

  test("one day deleted without a network while a colleague moves it: only that day is gone once there is one", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await deleteDay(main, t, 12, t.scope.this);
    await closeUndo(main, t);
    const day = "swim_20261112T070000Z";
    await desktop.change(ME, day, { start: { dateTime: "2026-11-13T13:00:00.000Z" }, end: { dateTime: "2026-11-13T13:30:00.000Z" } });
    desktop.offline = false;
    await refresh(main, t);
    await expect.poll(() => desktop.writes()).toEqual([`DELETE ${day}`]);

    const again = await restart(desktop);
    await expectDays(again, t, [9, 10, 11, 13], [16, 17, 18, 19, 20]);
    expect(await swimsInGoogle(desktop)).toEqual(EIGHT([9, 10, 11, 13, 16, 17, 18, 19, 20]));
    expect(desktop.writes()).toEqual([`DELETE ${day}`]);
  });

  test("this and following deleted without a network while a colleague moves one of those days: all of them are gone once there is one", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await deleteDay(main, t, 11, t.scope.following);
    await closeUndo(main, t);
    await desktop.change(ME, "swim_20261118T070000Z", { start: { dateTime: "2026-11-19T13:00:00.000Z" }, end: { dateTime: "2026-11-19T13:30:00.000Z" } });
    desktop.offline = false;
    await refresh(main, t);
    await expect.poll(() => desktop.writes()).toEqual(["PATCH swim"]);

    const again = await restart(desktop);
    await expectDays(again, t, [9, 10], []);
    expect(await swimsInGoogle(desktop)).toEqual(EIGHT([9, 10]));
    expect(desktop.writes()).toEqual(["PATCH swim"]);
  });

  test("this and following deleted without a network, and the series made one event on a later day elsewhere: that event stays", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await deleteDay(main, t, 11, t.scope.following);
    await closeUndo(main, t);
    await desktop.change(ME, "swim", { recurrence: null, start: { dateTime: "2026-11-13T13:00:00.000Z" }, end: { dateTime: "2026-11-13T13:30:00.000Z" } });
    desktop.offline = false;
    await refresh(main, t);
    await expect(main.getByText(t.errors.deleteDroppedAsSingle("Swimming"))).toBeVisible();

    const again = await restart(desktop);
    await expectDays(again, t, [13], []);
    expect(await swimsInGoogle(desktop)).toEqual(["13 14:00 Swimming"]);
    expect(desktop.writes()).toEqual([]);
  });

  test("one day deleted without a network, then this and following deleted from an earlier one, then Quit: the days before stay", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await deleteDay(main, t, 13, t.scope.this);
    await closeUndo(main, t);
    await deleteDay(main, t, 11, t.scope.following);
    await desktop.quit();
    expect(desktop.writes()).toEqual([]);

    desktop.offline = false;
    const online = await desktop.open();
    await expect.poll(() => swimsInGoogle(desktop)).toEqual(EIGHT([9, 10]));
    await expect.poll(() => swims(online)).toEqual(["9", "10"]);
    const again = await restart(desktop);
    await expectDays(again, t, [9, 10], []);
    expect(await swimsInGoogle(desktop)).toEqual(EIGHT([9, 10]));
    // the deletion of the one day may go first, but nothing goes twice or after the cut
    expect(["PATCH swim", "DELETE swim_20261113T070000Z,PATCH swim"]).toContain(desktop.writes().join());
  });

  test("one day deleted without a network, then this and following moved from an earlier one: that day stays deleted", async ({ desktop, t }) => {
    const main = await desktop.open();
    desktop.offline = true;
    await deleteDay(main, t, 13, t.scope.this);
    await closeUndo(main, t);
    desktop.offline = false;
    const online = await restart(desktop);
    await expect.poll(() => desktop.writes()).toEqual(["DELETE swim_20261113T070000Z"]);
    await (await blockOn(online, "Swimming", 11)).click();
    await choose(online, t.editor.edit);
    await dialog(online).getByLabel(t.editor.startTime).fill("08:30");
    await dialog(online).getByLabel(t.editor.endTime).fill("09:00");
    await choose(online, t.common.save);
    await choose(online, t.scope.following);
    await expect(dialog(online)).toBeHidden();

    const again = await restart(desktop);
    await expectDays(again, t, [9, 10, 11, 12], [16, 17, 18, 19, 20]);
    expect(await swimsInGoogle(desktop)).toEqual([...EIGHT([9, 10]), ...[11, 12, 16, 17, 18, 19, 20].map((day) => `${day} 08:30 Swimming`)]);
  });

  for (const network of [true, false]) {
    const still = network ? "while Undo is shown" : "before it went, after a time without a network,";
    test(`one day deleted, and ${still} the whole series is moved to another time: that day stays deleted`, async ({ desktop, t }) => {
      const main = await desktop.open();
      desktop.offline = !network;
      await deleteDay(main, t, 12, t.scope.this);
      if (!network) await closeUndo(main, t);
      // the person is quicker than the app, which asks for the calendars first and sends what waits after that
      const answer = desktop.hold((r) => r.path.endsWith("/calendarList"));
      desktop.offline = false;
      if (!network) await refresh(main, t);
      await main.getByRole("button", { name: t.toolbar.back }).click();
      await (await blockOn(main, "Swimming", 2)).click();
      await choose(main, t.editor.edit);
      await dialog(main).getByLabel(t.editor.startTime).fill("08:30");
      await dialog(main).getByLabel(t.editor.endTime).fill("09:00");
      await choose(main, t.common.save);
      await choose(main, t.scope.following);
      await expect(dialog(main)).toBeHidden();
      await expect(undoLine(main)).toBeHidden();
      answer();

      const again = await restart(desktop);
      await expectDays(again, t, [9, 10, 11, 13], [16, 17, 18, 19, 20]);
      expect(await swimsInGoogle(desktop)).toEqual([9, 10, 11, 13, 16, 17, 18, 19, 20].map((day) => `${day} 08:30 Swimming`));
      expect(desktop.writes()).toEqual(["DELETE swim_20261112T070000Z", "PATCH swim"]);
    });
  }

  test("one day deleted, and while Google takes its time with it the whole series is moved to another time: it is deleted once", async ({ desktop, t }) => {
    const main = await desktop.open();
    const answer = desktop.hold((r) => r.method === "DELETE");
    await deleteDay(main, t, 12, t.scope.this);
    await closeUndo(main, t);
    await expect.poll(() => desktop.waiting).toBeGreaterThan(0);
    await main.getByRole("button", { name: t.toolbar.back }).click();
    await (await blockOn(main, "Swimming", 2)).click();
    await choose(main, t.editor.edit);
    await dialog(main).getByLabel(t.editor.startTime).fill("08:30");
    await dialog(main).getByLabel(t.editor.endTime).fill("09:00");
    await choose(main, t.common.save);
    await choose(main, t.scope.following);
    answer();
    await expect(dialog(main)).toBeHidden();
    await desktop.quiet();
    expect(desktop.writes()).toEqual(["DELETE swim_20261112T070000Z", "PATCH swim"]);
    expect(await swimsInGoogle(desktop)).toEqual([9, 10, 11, 13, 16, 17, 18, 19, 20].map((day) => `${day} 08:30 Swimming`));
  });

  test("one day deleted, then the whole series moved to another time: that day stays deleted, the others are there once", async ({ desktop, t }) => {
    const main = await desktop.open();
    await deleteDay(main, t, 12, t.scope.this);
    await closeUndo(main, t);
    await expect.poll(() => desktop.writes()).toEqual(["DELETE swim_20261112T070000Z"]);
    await main.getByRole("button", { name: t.toolbar.back }).click();
    // the series starts here: "this and following" is the whole of it
    await (await blockOn(main, "Swimming", 2)).click();
    await choose(main, t.editor.edit);
    await dialog(main).getByLabel(t.editor.startTime).fill("08:30");
    await dialog(main).getByLabel(t.editor.endTime).fill("09:00");
    await choose(main, t.common.save);
    await choose(main, t.scope.following);
    await expect(dialog(main)).toBeHidden();

    const again = await restart(desktop);
    await expect(await blockOn(again, "Swimming", 11)).toHaveAttribute("title", /^08:30–09:00 /);
    expect(await swimsInGoogle(desktop)).toEqual([9, 10, 11, 13, 16, 17, 18, 19, 20].map((day) => `${day} 08:30 Swimming`));
    await expectDays(again, t, [9, 10, 11, 13], [16, 17, 18, 19, 20]);
    expect(desktop.writes()).toEqual(["DELETE swim_20261112T070000Z", "PATCH swim"]);
  });
});
