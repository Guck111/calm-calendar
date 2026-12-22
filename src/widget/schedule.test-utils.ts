// What the main window sends to a small window under test
import type { SharedSchedule } from "../shared/api/schedule";
import { CALENDARS, ME } from "../ui/app-scope.test-utils";

export const schedule = (over: Partial<SharedSchedule> = {}): SharedSchedule => ({
  accounts: [ME],
  calendars: CALENDARS,
  events: [],
  monthEvents: [],
  failed: false,
  offlineSince: null,
  calendarsSavedAt: null,
  eventsSavedAt: null,
  monthSavedAt: null,
  ...over,
});
