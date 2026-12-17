import { allSettled, fork } from "effector";
import { expect, it, vi } from "vitest";
import { clearCache, recall, remember } from "../shared/api/cache";
import { calendarRef } from "../shared/api/calendar";
import type { Calendar } from "../shared/api/types";
import { loadReminderEventsFx } from "./reminders";

const request = vi.hoisted(() => vi.fn(async () => ({ items: [] })));
vi.mock("../shared/api/bridge", async (original) => ({
  ...(await original<typeof import("../shared/api/bridge")>()),
  googleRequest: request,
}));

it("reads the events for reminders without pushing the saved answers out", async () => {
  clearCache();
  for (let i = 0; i < 80; i++) remember(`page ${i}`, i, i + 1);
  const calendar = { id: calendarRef("work@x", "work@x") } as Calendar;
  await allSettled(loadReminderEventsFx, { scope: fork(), params: { calendars: [calendar], id: 1 } });
  expect(request).toHaveBeenCalled();
  expect(recall("page 0")?.body).toBe(0);
});
