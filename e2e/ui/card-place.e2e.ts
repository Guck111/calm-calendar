// The event card stands next to the event it was opened from; the form stays in the middle of the window.
import type { Locator, Page } from "@playwright/test";
import { test, expect, openApp, eventBlock, dialog } from "./fixtures";

type Box = { x: number; y: number; width: number; height: number };

const boxOf = async (locator: Locator): Promise<Box> => {
  const box = await locator.boundingBox();
  if (!box) throw new Error("not on screen");
  return box;
};

const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;
const overlap = (a: Box, b: Box) => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

const expectInsideWindow = (page: Page, card: Box) => {
  const size = page.viewportSize()!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.y).toBeGreaterThanOrEqual(0);
  expect(right(card)).toBeLessThanOrEqual(size.width);
  expect(bottom(card)).toBeLessThanOrEqual(size.height);
};

/** opens the card of an event and waits until it has left the middle of the window */
const openCard = async (page: Page, title: string) => {
  const block = eventBlock(page, title);
  const blockBox = await boxOf(block);
  await block.click();
  const card = dialog(page);
  await expect(card.getByRole("heading", { name: title })).toBeVisible();
  await expect.poll(async () => overlap(await boxOf(card), blockBox)).toBe(false);
  return { block: blockBox, card: await boxOf(card) };
};

const guestList = (count: number) =>
  Array.from({ length: count }, (_, i) => ({ email: `guest${i + 1}@example.com`, displayName: `Guest ${i + 1}`, responseStatus: "accepted" }));

const files = Array.from({ length: 25 }, (_, i) => ({ fileUrl: `https://drive.google.com/file/d/${i}/view`, title: `Report ${i + 1}` }));

/** changes the Dentist event in the mock Google; with the new title on screen the rest of the change is there too */
const changeDentist = async (page: Page, refresh: string, change: Record<string, unknown>) => {
  await page.evaluate(async (body) => {
    const path = "/src/shared/api/mock.ts";
    const { mockInvoke } = await import(/* @vite-ignore */ path);
    const account = "me@example.com";
    await mockInvoke("google_request", { account, method: "PATCH", path: `/calendar/v3/calendars/${account}/events/p1`, body });
  }, change);
  await page.getByRole("button", { name: refresh }).click();
  await expect(eventBlock(page, String(change.summary))).toBeVisible();
};

const invitationToCall = (guests: number) => ({
  summary: `Call of ${guests}`,
  organizer: { email: "boss@example.com" },
  hangoutLink: "https://meet.google.com/abc-defg-hij",
  attendees: [{ email: "me@example.com", self: true, responseStatus: "needsAction" }, ...guestList(guests - 1)],
});

const guestsOnScreen = (guests: Locator) =>
  guests.evaluate((list) => {
    const end = list.getBoundingClientRect().bottom;
    const rows = [...list.children].map((row) => row.getBoundingClientRect());
    const onScreen = rows.filter((row) => row.top < end);
    const last = onScreen.at(-1)!;
    return { shownOfLast: (end - last.top) / last.height, count: onScreen.length, below: rows.length - onScreen.length };
  });

const expectButtonsInView = (page: Page, edit: string) =>
  expect
    .poll(() =>
      dialog(page)
        .getByRole("button", { name: edit })
        .evaluate((button) => button.closest("[role=dialog]")!.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom),
    )
    .toBeGreaterThanOrEqual(0);

/** every place and size the open card takes over half a second, frame by frame, without the opening animation */
const placesOverTime = (page: Page) =>
  dialog(page).evaluate(async (card: HTMLElement) => {
    const places = new Set<string>();
    for (let frame = 0; frame < 30; frame++) {
      await new Promise(requestAnimationFrame);
      places.add(`${card.offsetLeft},${card.offsetTop} ${card.offsetWidth}x${card.offsetHeight}`);
    }
    return [...places];
  });

test("the card opens right after its event and does not cover it", async ({ page }) => {
  await openApp(page);
  const { block, card } = await openCard(page, "Dentist");
  expect(card.x - right(block)).toBeGreaterThanOrEqual(0);
  expect(card.x - right(block)).toBeLessThanOrEqual(12);
  expectInsideWindow(page, card);
});

test("an event in the last column: the card stands before it", async ({ page }) => {
  await openApp(page);
  const { block, card } = await openCard(page, "Hike");
  expect(block.x - right(card)).toBeGreaterThanOrEqual(0);
  expect(block.x - right(card)).toBeLessThanOrEqual(12);
  expectInsideWindow(page, card);
});

test("an event at the bottom of the window: the card moves up to stay in view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  await openApp(page);
  const block = eventBlock(page, "Dinner with parents");
  await block.scrollIntoViewIfNeeded();
  const { card } = await openCard(page, "Dinner with parents");
  expectInsideWindow(page, card);
});

test("Month: the card stands next to the event too", async ({ page, t }) => {
  await openApp(page);
  await page.getByRole("tab", { name: t.toolbar.views.month }).click();
  const chip = page.locator('main button[data-event-key][title="Dentist"]');
  const chipBox = await boxOf(chip);
  await chip.click();
  const card = dialog(page);
  await expect(card.getByRole("heading", { name: "Dentist" })).toBeVisible();
  await expect.poll(async () => overlap(await boxOf(card), chipBox)).toBe(false);
  expectInsideWindow(page, await boxOf(card));
});

test("Edit moves to the form in the middle of the window", async ({ page, t }) => {
  await openApp(page);
  await openCard(page, "Dentist");
  await dialog(page).getByRole("button", { name: t.editor.edit }).click();
  const form = dialog(page);
  await expect(form.getByPlaceholder(t.editor.titlePlaceholder)).toBeVisible();
  const size = page.viewportSize()!;
  await expect
    .poll(async () => {
      const box = await boxOf(form);
      return Math.abs(box.x + box.width / 2 - size.width / 2);
    })
    .toBeLessThanOrEqual(1);
});

test("a click outside the card closes it", async ({ page }) => {
  await openApp(page);
  const { card } = await openCard(page, "Dentist");
  await page.mouse.click(card.x + card.width / 2, bottom(card) + 40 < page.viewportSize()!.height ? bottom(card) + 40 : card.y - 40);
  await expect(dialog(page)).toBeHidden();
});

test.describe("right to left", () => {
  test.use({ lang: "ar" });

  test("the card stands on the other side of the event", async ({ page }) => {
    await openApp(page);
    const { block, card } = await openCard(page, "Dentist");
    expect(block.x - right(card)).toBeGreaterThanOrEqual(0);
    expect(block.x - right(card)).toBeLessThanOrEqual(12);
    expectInsideWindow(page, card);
  });
});

for (const height of [540, 800, 1100]) {
  test(`an invitation to a call with 200 guests in a window ${height} px high: the card stands still, its buttons in view`, async ({ page, t }) => {
    await page.setViewportSize({ width: 1280, height });
    await openApp(page);
    const call = invitationToCall(200);
    await changeDentist(page, t.toolbar.refresh, call);
    await openCard(page, call.summary);
    expect(await placesOverTime(page)).toHaveLength(1);
    expectInsideWindow(page, await boxOf(dialog(page)));
    await expectButtonsInView(page, t.editor.edit);
  });
}

test("a card as high as the window allows stands still", async ({ page, t }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  await openApp(page);
  await changeDentist(page, t.toolbar.refresh, { summary: "All hands", attachments: files });
  await openCard(page, "All hands");
  expect(await placesOverTime(page)).toHaveLength(1);
  expectInsideWindow(page, await boxOf(dialog(page)));
});

test("a card as wide as the window allows stands still", async ({ page }) => {
  await page.setViewportSize({ width: 500, height: 900 });
  await openApp(page);
  await openCard(page, "Dentist");
  expect(await placesOverTime(page)).toHaveLength(1);
  expectInsideWindow(page, await boxOf(dialog(page)));
});

test("a long guest list scrolls inside the card, also from the keyboard", async ({ page, t }) => {
  await openApp(page);
  await changeDentist(page, t.toolbar.refresh, { summary: "All hands", attendees: guestList(100) });
  await openCard(page, "All hands");
  const guests = dialog(page).getByRole("list", { name: t.editor.guests });
  const last = guests.getByRole("listitem").last();
  await expect(last).not.toBeInViewport();
  for (let i = 0; i < 10 && !(await guests.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Shift+Tab");
  await expect(guests).toBeFocused();
  await page.keyboard.press("End");
  await expect(last).toBeInViewport();
});

test("a guest is cut in the middle only when more guests follow", async ({ page, t }) => {
  test.setTimeout(60_000);
  await openApp(page);
  const guests = dialog(page).getByRole("list", { name: t.editor.guests });
  for (let count = 5; count <= 13; count++) {
    const call = invitationToCall(count);
    await changeDentist(page, t.toolbar.refresh, call);
    await openCard(page, call.summary);
    for (const height of [540, 680, 681, 800, 1100]) {
      await page.setViewportSize({ width: 1440, height });
      const { shownOfLast, below } = await guestsOnScreen(guests);
      const where = `${count} guests, window ${height} px high`;
      if (below > 0) {
        expect(shownOfLast, where).toBeGreaterThan(0.3);
        expect(shownOfLast, where).toBeLessThan(0.7);
      } else {
        expect(shownOfLast, where).toBeCloseTo(1, 1);
      }
      expect(await dialog(page).evaluate((card) => card.scrollHeight - card.clientHeight), `${where}: the card itself does not scroll`).toBe(0);
      await expectButtonsInView(page, t.editor.edit);
    }
    await page.keyboard.press("Escape");
  }
});

test("a low window shows fewer guests, so the buttons of a meeting with a description stay in view", async ({ page, t }) => {
  await openApp(page);
  const call = { ...invitationToCall(200), description: "Agenda in the doc" };
  await changeDentist(page, t.toolbar.refresh, call);
  await openCard(page, call.summary);
  const guests = dialog(page).getByRole("list", { name: t.editor.guests });
  for (const [height, count] of [
    [680, 6],
    [681, 9],
  ]) {
    await page.setViewportSize({ width: 1440, height });
    expect((await guestsOnScreen(guests)).count, `window ${height} px high`).toBe(count);
    expect(await dialog(page).evaluate((card) => card.scrollHeight - card.clientHeight), `window ${height} px high`).toBe(0);
    await expectButtonsInView(page, t.editor.edit);
  }
});

test("a long guest list is as wide as the card's details: the scrollbar stands away from the names", async ({ page, t }) => {
  await openApp(page);
  const call = invitationToCall(200);
  await changeDentist(page, t.toolbar.refresh, call);
  await openCard(page, call.summary);
  const list = await boxOf(dialog(page).getByRole("list", { name: t.editor.guests }));
  const details = await boxOf(dialog(page).locator("dl"));
  expect(right(list)).toBeCloseTo(right(details), 0);
});

test("a short guest list is shown whole and is not a stop for Tab", async ({ page, t }) => {
  await openApp(page);
  await changeDentist(page, t.toolbar.refresh, { summary: "All hands", attendees: guestList(5) });
  await openCard(page, "All hands");
  const guests = dialog(page).getByRole("list", { name: t.editor.guests });
  expect(await guests.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  await guests.evaluate((el) => el.focus());
  await expect(guests).not.toBeFocused();
});

test("the travel time from another account stays on one line next to a long address", async ({ page, t }) => {
  await openApp(page);
  await page.evaluate(async () => {
    const path = "/src/shared/api/mock.ts";
    const { mockInvoke } = await import(/* @vite-ignore */ path);
    const at = (hour: number) => ({ dateTime: new Date(2026, 10, 12, hour).toISOString() });
    const meeting = { summary: "Budget review", iCalUID: "both", start: at(13), end: at(14) };
    const patch = (account: string, calendar: string, id: string, body: object) =>
      mockInvoke("google_request", { account, method: "PATCH", path: `/calendar/v3/calendars/${calendar}/events/${id}`, body });
    await patch("me@example.com", "me@example.com", "p1", meeting);
    await patch("work@example.com", "work", "w0", { ...meeting, extendedProperties: { private: { calmTravelMinutes: "90" } } });
  });
  await page.getByRole("button", { name: t.toolbar.refresh }).click();
  await eventBlock(page, "Budget review").click();
  const travel = dialog(page).getByText("1 h 30 min");
  const height = () => travel.evaluate((el) => (el as HTMLElement).offsetHeight);
  const oneLine = await height();
  await dialog(page)
    .getByText("work@example.com", { exact: true })
    .evaluate((address) => (address.textContent = "maximiliane.mustermann-schmidt@very-long-company-name.example.com"));
  expect(await height()).toBe(oneLine);
});

for (const style of ["calm", "classic"]) {
  test.describe(`the card in ${style}`, () => {
    test.use({ storage: { appearance: { style, accent: "yellow", display: "auto", text: "auto" } } });

    test("Join is as high in the smallest window as in a large one", async ({ page, t }) => {
      await openApp(page);
      await changeDentist(page, t.toolbar.refresh, { summary: "All hands", hangoutLink: "https://meet.google.com/abc-defg-hij", attachments: files });
      await openCard(page, "All hands");
      const join = dialog(page).getByRole("button", { name: t.meeting.join });
      const height = () => join.evaluate((el: HTMLElement) => el.offsetHeight);
      await page.setViewportSize({ width: 1280, height: 2000 });
      const full = await height();
      await page.setViewportSize({ width: 760, height: 540 });
      expect(await height()).toBe(full);
    });

    test.describe("of a meeting in two accounts", () => {
      test.use({ lang: "ru" });

      test("wraps a very long address", async ({ page, t }) => {
        const address = `${"averylongmailboxname".repeat(6)}@example.com`;
        await page.route("**/src/shared/api/mock.ts*", async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response, body: (await response.text()).replaceAll("work@example.com", address) });
        });
        await openApp(page);
        await eventBlock(page, "Встреча выпускников").click();
        await expect(dialog(page).getByText(t.accounts.alsoIn(address))).toBeVisible();
        expect(await dialog(page).evaluate((card) => card.scrollWidth - card.clientWidth)).toBe(0);
      });
    });
  });
}
