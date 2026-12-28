// What a window on the widget model (widget, tray agenda, quick add) does while it is open: reads the accounts
// when it opens and follows the other windows. A sign-in or sign-out is followed by each of them.
import { useUnit } from "effector-react";
import { useEffect } from "react";
import { broadcast, subscribe } from "@/shared/api/bus";
import { onEventsChanged } from "@/shared/api/changes";
import { received, type SharedSchedule } from "@/shared/api/schedule";
import type { SharedTasks } from "@/shared/api/tasks";
import { $tasksWaiting, $timesShown, $waiting, authChanged, monthShown, scheduleAsked, scheduleShared, scheduleShown, tasksAsked, tasksShared, widgetStarted } from "./model";

type Follows = {
  /** a window that shows tasks too. Said by every window: one that forgets it would show none */
  schedule: boolean;
  /** a window with the month grid: it asks for the events of the shown month too */
  month?: boolean;
};

/** A message may be lost while the windows are made, so a window left waiting asks again, ever more rarely. After the last
 *  time the main window has nothing to say. The tray agenda and quick add ask anew when they come on screen; of the
 *  widget Rust tells the main window, which then sends the events by itself */
const ASK_AGAIN_MS = [5, 10, 20, 40, 80, 160, 300].map((seconds) => seconds * 1000);

const useAskAgain = (waiting: boolean, ask: () => void): void => {
  const shown = useUnit($timesShown);

  useEffect(() => {
    if (!waiting) return;
    let timer: number | undefined;
    const askIn = ([pause, ...later]: number[]) => {
      if (pause === undefined) return;
      timer = window.setTimeout(() => {
        ask();
        askIn(later);
      }, pause);
    };
    if (shown > 0) ask();
    askIn(ASK_AGAIN_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, shown, ask]);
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

  const [waiting, tasksWaiting] = useUnit([$waiting, $tasksWaiting]);
  useAskAgain(waiting, ask);
  useAskAgain(schedule && tasksWaiting, askTasks);

  useEffect(() => {
    if (schedule) showSchedule();
    if (month) showMonth();
    start();
    const offs = [
      subscribe("auth-changed", () => onAuth()),
      onEventsChanged((change) => broadcast("events-written", change)),
      // what was sent before this window listened is asked for
      subscribe<SharedSchedule>("events-shared", (schedule) => sent(received(schedule)), () => ask()),
    ];
    if (schedule) offs.push(subscribe<SharedTasks>("tasks-shared", shared, () => askTasks()));
    return () => offs.forEach((off) => off());
  },
  // Stryker disable next-line ArrayDeclaration: the units never change and the window's options are fixed at its start, so any list runs the effect once
  [start, onAuth, sent, ask, shared, askTasks, showSchedule, showMonth, schedule, month]);
};
