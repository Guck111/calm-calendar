import { test, expect } from "./fixtures";

test.use({ storage: { mockDemo: true } });

test("dismiss the sign-in card, edit the preview, restart and sign in", async ({ page, t }) => {
  await page.goto("/");
  const intro = page.getByRole("dialog", { name: t.auth.signIn });
  await expect(intro).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(intro).toBeHidden();
  await page.locator("main").getByRole("button", { name: t.demo.label }).click();
  await intro.getByRole("button", { name: t.common.close }).click();
  await expect(page.locator("main")).toContainText(t.demo.label);
  await expect(page.locator("aside")).toContainText(t.demo.privacy);
  await expect(page.locator("aside")).toContainText(t.demo.access);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("listbox")).toBeVisible();
  await expect(page.getByRole("listbox")).not.toContainText(t.welcome.command);
  await page.keyboard.press("Escape");
  await expect(page.locator("main")).toContainText(t.demo.team);
  const input = page.locator("aside input[aria-label='Quick add an event']");
  await input.fill("tomorrow 6am Trial appointment 30 min");
  await input.press("Enter");
  await expect(page.locator("main")).toContainText("Trial appointment");
  await page.reload();
  await expect(intro).toHaveCount(0);
  await expect(page.locator("main")).toContainText(t.demo.team);
  await expect(page.locator("main")).not.toContainText("Trial appointment");
  await page.getByRole("button", { name: t.auth.signIn, exact: true }).click();
  await expect(page.locator("main")).toContainText("Team standup");
  await expect(page.locator("main")).not.toContainText(t.demo.label);
});

test("a missing client does not prevent trying an example and can be configured later", async ({ page, t }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.setup) {
      localStorage.setItem("calm.mockNoClient", "true");
      sessionStorage.setup = "done";
    }
  });
  await page.goto("/");
  const intro = page.getByRole("dialog", { name: t.auth.signIn });
  await expect(intro).toContainText(t.auth.clientTitle);
  await intro.getByRole("button", { name: t.common.close }).click();
  await expect(page.locator("main")).toContainText(t.demo.team);
  await page.locator("aside").getByRole("button", { name: t.auth.clientTitle }).click();
  await expect(intro.locator("textarea")).toBeFocused();
  await intro.locator("textarea").fill("client");
  await intro.getByRole("button", { name: t.common.save }).click();
  await page.locator("aside").getByRole("button", { name: t.auth.signIn, exact: true }).click();
  await expect(page.locator("main")).toContainText("Team standup");
});
