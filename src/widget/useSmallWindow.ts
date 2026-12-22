// What a window on the widget model (widget, tray agenda, quick add) does while it is open: reads the accounts
// when it opens and follows the other windows. A sign-in or sign-out is followed by each of them.
import { useUnit } from "effector-react";
import { useEffect } from "react";
import { broadcast, subscribe } from "../shared/api/bus";
import { VISIBILITY_KEY, onEventWritten } from "../shared/api/calendar";
import type { SharedTasks } from "../shared/api/tasks";
import { FEEDS_KEY } from "../shared/lib/feeds";
import { HOLIDAYS_KEY } from "../shared/lib/holidays";
import { authChanged, monthShown, refreshRequested, scheduleShown, tasksAsked, tasksShared, widgetStarted } from "./model";

const CALENDAR_KEYS: (string | null)[] = [VISIBILITY_KEY, FEEDS_KEY, HOLIDAYS_KEY];

type Follows = {
  /** a window that shows events and tasks: it reads the events, gets the tasks from the main window and follows changes made in another window.
   *  Said by every window: one that forgets it would show no events */
  schedule: boolean;
  /** calendars shown or hidden in the main window, subscriptions and holidays from the settings: for a window that does not read on every show */
  visibility?: boolean;
  /** a window with the month grid: it reads the events of the shown month too */
  month?: boolean;
};

export const useSmallWindow = ({ schedule, visibility = false, month = false }: Follows): void => {
  const [start, onAuth, refresh, shared, askTasks, showSchedule, showMonth] = useUnit([
    widgetStarted,
    authChanged,
    refreshRequested,
    tasksShared,
    tasksAsked,
    scheduleShown,
    monthShown,
  ]);

  useEffect(() => {
    if (schedule) showSchedule();
    if (month) showMonth();
    start();
    const offs = [subscribe("auth-changed", () => onAuth()), onEventWritten((written) => broadcast("event-written", written))];
    if (schedule) {
      // the tasks sent before this window listened are asked for
      offs.push(subscribe("events-changed", () => refresh()), subscribe<SharedTasks>("tasks-shared", shared, () => askTasks()));
    }
    if (visibility) {
      const onStorage = (e: StorageEvent) => {
        if (CALENDAR_KEYS.includes(e.key)) refresh();
      };
      window.addEventListener("storage", onStorage);
      offs.push(() => window.removeEventListener("storage", onStorage));
    }
    return () => offs.forEach((off) => off());
  },
  // Stryker disable next-line ArrayDeclaration: the units never change and the window's options are fixed at its start, so any list runs the effect once
  [start, onAuth, refresh, shared, askTasks, showSchedule, showMonth, schedule, visibility, month]);
};
