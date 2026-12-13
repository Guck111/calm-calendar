import { useUnit } from "effector-react";
import { t } from "../shared/i18n";
import type { MouseEvent } from "react";
import { $calendarById } from "../model/calendars";
import { eventOpened, slotClicked } from "../model/editor";
import { $events } from "../model/events";
import { $cursor, $now, $today, dayOpened } from "../model/view";
import { $weekNumbers } from "../model/display";
import type { CalendarEvent } from "../shared/api/types";
import {
  formatDayNumber,
  formatWeekNumber,
  formatMonthShort,
  formatTime,
  isSameDay,
  isSameMonth,
  monthGrid,
  startOfDay,
  weekdayIndex,
  weekdayLabels,
  toDateKey,
} from "../shared/lib/date";
import { eventsForDay, isAllDayLike } from "../shared/lib/layout";
import { tasksForDay } from "../shared/lib/tasks";
import { $gridTasks } from "../model/tasks";
import { $taskDrop } from "../model/task-drag";
import { TaskChip, byDone } from "./TaskChip";
import { cx } from "./Button";
import { eventStyle } from "./eventColor";
import { EventTitle } from "./EventTitle";
import s from "./MonthView.module.css";

const MAX_VISIBLE = 4;

export const MonthView = () => {
  const [cursor, today, now, events, calendars, weekNumbers] = useUnit([
    $cursor,
    $today,
    $now,
    $events,
    $calendarById,
    $weekNumbers,
  ]);
  const [openEvent, openDay, createAt] = useUnit([eventOpened, dayOpened, slotClicked]);
  const tasks = useUnit($gridTasks);
  const drop = useUnit($taskDrop);
  const days = monthGrid(cursor);

  const onCellClick = (day: Date) => (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    const start = startOfDay(day);
    start.setHours(9);
    createAt({ start });
  };

  const chip = (event: CalendarEvent, day: Date) => {
    const block = isAllDayLike(event);
    // the title shows again at the start of each week row: Monday or Sunday, by the language
    const continues = block && !isSameDay(event.start, day) && weekdayIndex(day) !== 0;
    return (
      <button
        key={event.key}
        className={cx(s.event, block && s.block, continues && s.continues, event.end <= now && s.past)}
        style={eventStyle(calendars.get(event.calendarId), event)}
        onClick={() => openEvent(event)}
        title={event.title}
        data-event-key={event.key}
      >
        {!block && <span className={s.dot} />}
        {!block && <span className={s.time}>{formatTime(event.start)}</span>}
        <span className={s.label}>
          <EventTitle event={event} />
        </span>
      </button>
    );
  };

  return (
    <div className={s.month}>
      <div className={s.weekdays}>
        {weekdayLabels().map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </div>
      <div className={s.grid}>
        {days.map((day, i) => {
          // events first, then the tasks of the day: together they share the lines of the cell
          const list = [
            ...eventsForDay(events, day).map((e) => chip(e, day)),
            ...tasksForDay(tasks, day)
              .sort(byDone)
              .map((task) => <TaskChip key={task.key} task={task} />),
          ];
          const hidden = list.length - MAX_VISIBLE;
          const visible = hidden > 0 ? list.slice(0, MAX_VISIBLE - 1) : list;
          return (
            <div
              key={day.getTime()}
              className={cx(s.cell, !isSameMonth(day, cursor) && s.outside, drop?.day === toDateKey(day) && s.dropOver)}
              onClick={onCellClick(day)}
              // a dragged task dropped here gets this day
              data-drop-day={toDateKey(day)}
              data-drop-over={drop?.day === toDateKey(day)}
            >
              {weekNumbers && i % 7 === 0 && (
                <span className={s.weekNo} title={t.time.week(formatWeekNumber(day))}>
                  {formatWeekNumber(day)}
                </span>
              )}
              <button
                className={cx(s.dayNumber, isSameDay(day, today) && s.today)}
                onClick={() => openDay(day)}
                title={t.common.openDay}
              >
                {day.getDate() === 1 ? `${formatDayNumber(day)} ${formatMonthShort(day)}` : formatDayNumber(day)}
              </button>
              {visible}
              {hidden > 0 && (
                <button className={s.more} onClick={() => openDay(day)}>
                  {t.month.more(hidden + 1)}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
