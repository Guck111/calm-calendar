// Settings → Help: the switch for anonymous usage statistics, with a plain list of what is sent.
// The browser has no app behind it, so nothing is sent here: the switch is off and locked.
import type { Lang } from "../../src/shared/i18n";
import { test, expect, openApp, openSettings, DICTS } from "./fixtures";

for (const lang of Object.keys(DICTS) as Lang[]) {
  test.describe(`usage statistics switch, ${lang}`, () => {
    test.use({ lang });

    test("Help has the switch and says what is sent; without the app it is off and locked", async ({ page, t }) => {
      await openApp(page);
      const settings = await openSettings(page, t, "groupHelp");
      const help = settings.getByRole("tabpanel", { name: t.settings.groupHelp });
      const stats = help.getByRole("switch", { name: t.settings.usageStats });
      await stats.scrollIntoViewIfNeeded();
      await expect(stats).toBeVisible();
      await expect(stats).toBeDisabled();
      await expect(stats).not.toBeChecked();
      await expect(help.getByText(t.settings.usageStatsText)).toBeVisible();
      // the long explanation wraps inside the section instead of widening it
      const fits = await help.evaluate((el) => el.scrollWidth <= el.clientWidth);
      expect(fits).toBe(true);
    });
  });
}
