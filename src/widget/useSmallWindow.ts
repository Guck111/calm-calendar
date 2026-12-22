// What a window on the widget model (widget, tray agenda, quick add) does while it is open: reads the accounts
// when it opens and follows the other windows. A sign-in or sign-out is followed by each of them.
import { useUnit } from "effector-react";
import { useEffect } from "react";
import { broadcast, subscribe } from "../shared/api/bus";
import { onEventWritten } from "../shared/api/calendar";
import { received, type SharedSchedule } from "../shared/api/schedule";
import type { SharedTasks } from "../shared/api/tasks";
import { authChanged, monthShown, scheduleAsked, scheduleShared, scheduleShown, tasksAsked, tasksShared, widgetStarted } from "./model";

type Follows = {
  /** a window that shows tasks too. Said by every window: one that forgets it would show none */
  schedule: boolean;
  /** a window with the month grid: it asks for the events of the shown month too */
  month?: boolean;
};

export const useSmallWindow = ({ schedule, month = false }: Follows): void => {
  const [start, onAuth, sent, ask, shared, askTasks, showSchedule, showMonth] = useUnit([
    widgetStarted,
    authChanged,
    scheduleShared,
    scheduleAsked,
    tasksShared,
    tasksAsked,
    scheduleShown,
    monthShown,
  ]);

  useEffect(() => {
    if (schedule) showSchedule();
    if (month) showMonth();
    start();
    const offs = [
      subscribe("auth-changed", () => onAuth()),
      onEventWritten((written) => broadcast("event-written", written)),
      // what was sent before this window listened is asked for
      subscribe<SharedSchedule>("events-shared", (schedule) => sent(received(schedule)), () => ask()),
    ];
    if (schedule) offs.push(subscribe<SharedTasks>("tasks-shared", shared, () => askTasks()));
    return () => offs.forEach((off) => off());
  },
  // Stryker disable next-line ArrayDeclaration: the units never change and the window's options are fixed at its start, so any list runs the effect once
  [start, onAuth, sent, ask, shared, askTasks, showSchedule, showMonth, schedule, month]);
};
