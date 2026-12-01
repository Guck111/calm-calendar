// The reminder sound in Settings → Reminders. In the browser there is no app to play it: the list is shown, switched off.
import { test, expect, openApp, openSettings } from "./fixtures";

test("the reminder sound is the last choice of the Reminders section", async ({ page, t }) => {
  await openApp(page);
  const settings = await openSettings(page, t);
  await settings.getByRole("tab", { name: t.settings.groupReminders }).click();
  const reminders = settings.getByRole("tabpanel", { name: t.settings.groupReminders });
  const sound = reminders.getByRole("combobox", { name: t.sound.label });
  await expect(sound).toBeVisible();
  await expect(sound).toBeDisabled();
  await expect(sound).toHaveValue("windows");
  await expect(sound.getByRole("option")).toHaveText([
    t.sound.names.off,
    t.sound.names.windows,
    t.sound.names.chime,
    t.sound.names.bell,
    t.sound.names.marimba,
    t.sound.choose,
  ]);
  await expect(reminders.getByText(t.sound.text)).toBeVisible();

  const alert = (await reminders.getByRole("combobox", { name: t.alert.label }).boundingBox())!;
  const box = (await sound.boundingBox())!;
  expect(box.y).toBeGreaterThan(alert.y);
});

test.describe("in Russian", () => {
  test.use({ lang: "ru" });
  test("the sounds are named in Russian", async ({ page, t }) => {
    await openApp(page);
    const settings = await openSettings(page, t);
    await settings.getByRole("tab", { name: t.settings.groupReminders }).click();
    const sound = settings.getByRole("combobox", { name: "Звук напоминания" });
    await expect(sound.getByRole("option")).toHaveText(["Без звука", "Звук Windows", "Перезвон", "Колокольчик", "Маримба", "Выбрать файл…"]);
  });
});
