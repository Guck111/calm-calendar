// Deleting a meeting two accounts are invited to, through the demo Google: it does not come back from the other account
import { describe, expect, it } from "vitest";
import { fromEvent } from "@/model/event-draft";
import { addDays } from "@/shared/lib/date";
import { deleteOccurrence } from "./event-delete";
import { listCalendars } from "./calendar";
import { loadEvents } from "./load";
import type { CalendarEvent } from "./types";

describe("deleting a meeting two accounts are invited to", () => {
  it("removes it from both accounts: the next read does not show the other account's copy", async () => {
    const calendars = (await Promise.all(["me@example.com", "work@example.com"].map(listCalendars))).flat();
    const now = new Date();
    const range = { start: addDays(now, -14), end: addDays(now, 21) };
    const reunions = async (): Promise<CalendarEvent[]> =>
      (await loadEvents(calendars, range)).events.filter((e) => e.iCalUID === "demo-both@example.com");
    const [shown] = await reunions();
    expect(shown.alsoIn).toHaveLength(1);
    await deleteOccurrence(fromEvent(shown), "this");
    expect(await reunions()).toEqual([]);
  });
});
