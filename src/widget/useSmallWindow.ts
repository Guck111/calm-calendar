// What a window on the widget model (widget, tray agenda, quick add) does while it is open: reads the accounts
// when it opens and follows the other windows. A sign-in or sign-out is followed by each of them.
import { useUnit } from "effector-react";
import { useEffect } from "react";
import { subscribe } from "../shared/api/bus";
import { VISIBILITY_KEY } from "../shared/api/calendar";
import { TASK_VISIBILITY_KEY } from "../shared/api/tasks";
import { FEEDS_KEY } from "../shared/lib/feeds";
import { HOLIDAYS_KEY } from "../shared/lib/holidays";
import { authChanged, monthShown, refreshRequested, scheduleShown, tasksRefreshRequested, widgetStarted } from "./model";

const CALENDAR_KEYS: (string | null)[] = [VISIBILITY_KEY, FEEDS_KEY, HOLIDAYS_KEY];

type Follows = {
  /** a window that shows events and tasks: it reads them and follows changes made in another window.
   *  Said by every window: one that forgets it would show no events */
  schedule: boolean;
  /** calendars and task lists shown or hidden in the main window, subscriptions and holidays from the settings: for a window that does not read on every show */
  visibility?: boolean;
  /** a window with the month grid: it reads the events of the shown month too */
  month?: boolean;
};

export const useSmallWindow = ({ schedule, visibility = false, month = false }: Follows): void => {
  const [start, onAuth, refresh, refreshTasks, showSchedule, showMonth] = useUnit([
    widgetStarted,
    authChanged,
    refreshRequested,
    tasksRefreshRequested,
    scheduleShown,
    monthShown,
  ]);

  useEffect(() => {
    if (schedule) showSchedule();
    if (month) showMonth();
    start();
    const offs = [subscribe("auth-changed", () => onAuth())];
    if (schedule) {
      offs.push(subscribe("events-changed", () => refresh()), subscribe("tasks-changed", () => refreshTasks()));
    }
    if (visibility) {
      const onStorage = (e: StorageEvent) => {
        if (CALENDAR_KEYS.includes(e.key)) refresh();
        if (e.key === TASK_VISIBILITY_KEY) refreshTasks();
      };
      window.addEventListener("storage", onStorage);
      offs.push(() => window.removeEventListener("storage", onStorage));
    }
    return () => offs.forEach((off) => off());
  }, [start, onAuth, refresh, refreshTasks, showSchedule, showMonth, schedule, visibility, month]);
};
