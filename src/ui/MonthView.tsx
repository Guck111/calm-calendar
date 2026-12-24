import { useUnit } from "effector-react";
import { t } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import type { MouseEvent } from "react";
import { $calendarById } from "@/model/calendars";
import { $opened, eventOpened, slotClicked } from "@/model/editor";
import { $events } from "@/model/events";
import { $cursor, $now, $today, dayOpened } from "@/model/view";
import { $weekNumbers } from "@/model/display";
import type { CalendarEvent } from "@/shared/api/types";
import {
  formatDayNumber,
  formatFullDate,
  formatWeekNumber,
  formatFirstOfMonth,
  formatTime,
  isSameDay,
  isSameMonth,
  monthGrid,
  startOfDay,
  weekdayLabels,
  toDateKey,
} from "@/shared/lib/date";
import { eventsForDay, isAllDayLike } from "@/shared/lib/layout";
import { isWeekend } from "@/shared/lib/free";
import { shownLines, weekBars, type MonthBar } from "@/shared/lib/month";
import { tasksForDay } from "@/shared/lib/tasks";
import { $gridTasks } from "@/model/tasks";
import { $taskDrop } from "@/model/task-drag";
import { TaskChip, byDone } from "./TaskChip";
import { cx } from "./Button";
import { eventStyle } from "./eventColor";
import { EventTitle, spokenTitle } from "./EventTitle";
import { useLineRoom } from "./useLineRoom";
import s from "./MonthView.module.css";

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
  const opened = useUnit($opened);
  const days = monthGrid(cursor);
  // timed events and tasks of each day share the lines with the bars
  const others = days.map((day) => ({
    timed: eventsForDay(events, day).filter((e) => !isAllDayLike(e)),
    tasks: tasksForDay(tasks, day).sort(byDone),
  }));
  const counts = others.map((day) => day.timed.length + day.tasks.length);
  const { ref: grid, room } = useLineRoom();
  const rows = Array.from({ length: 6 }, (_, r) => weekBars(events, days.slice(r * 7, r * 7 + 7), counts.slice(r * 7, r * 7 + 7), room));

  const onCellClick = (day: Date) => (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    const start = startOfDay(day);
    start.setHours(9);
    createAt({ start });
  };

  const chip = (event: CalendarEvent, bar?: MonthBar) => (
    <button
      type="button"
      key={event.key}
      className={cx(
        s.event,
        bar && s.block,
        bar && !bar.first && s.joinsBefore,
        bar && !bar.last && s.joinsAfter,
        event.end <= now && s.past,
        opened?.key === event.key && s.selected,
      )}
      style={eventStyle(calendars.get(event.calendarId), event)}
      onClick={() => openEvent(event)}
      title={titleOf(event)}
      // a piece of a bar without its title still names the event
      aria-label={bar && !bar.first ? spokenTitle(event) : undefined}
      data-event-key={event.key}
    >
      {!bar && <span className={s.dot} />}
      {!bar && <span className={s.time}>{formatTime(event.start)}</span>}
      {(!bar || bar.first) && (
        <span className={s.label}>
          <EventTitle event={event} />
        </span>
      )}
    </button>
  );

  return (
    <div className={s.month}>
      <div className={s.weekdays}>
        {weekdayLabels().map((d, i) => (
          <span key={i} className={cx(isWeekend(days[i]) && s.weekend)}>
            {d}
          </span>
        ))}
      </div>
      <div className={s.grid} ref={grid}>
        {days.map((day, i) => {
          // bars of all-day events first, then timed events, then the tasks of the day
          // an empty line keeps a bar from an earlier day level with the rest of it
          const list = [
            ...rows[Math.floor(i / 7)][i % 7].map((bar) => bar && chip(bar.event, bar)),
            ...others[i].timed.map((e) => chip(e)),
            ...others[i].tasks.map((task) => <TaskChip key={task.key} task={task} />),
          ];
          const visible = list.slice(0, shownLines(list.length, room));
          const hidden = list.length - visible.length;
          return (
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- a press on an empty day is for the mouse, the keyboard has N and Create
            <div
              key={day.getTime()}
              className={cx(s.cell, !isSameMonth(day, cursor) && s.outside, drop?.day === toDateKey(day) && s.dropOver)}
              onClick={onCellClick(day)}
              // a dragged task dropped here gets this day
              data-drop-day={toDateKey(day)}
              role="group"
              aria-label={formatFullDate(day)}
              data-drop-over={drop?.day === toDateKey(day)}
            >
              {weekNumbers && i % 7 === 0 && (
                <span className={s.weekNo} title={t.time.week(formatWeekNumber(day))}>
                  {formatWeekNumber(day)}
                </span>
              )}
              <button
                type="button"
                className={cx(s.dayNumber, isSameDay(day, today) && s.today)}
                onClick={() => openDay(day)}
                title={t.common.openDay}
                aria-label={formatFullDate(day)}
                aria-current={isSameDay(day, today) ? "date" : undefined}
              >
                {day.getDate() === 1 ? formatFirstOfMonth(day) : formatDayNumber(day)}
              </button>
              {visible.map((line, n) => line ?? <span key={`gap${n}`} className={s.gap} aria-hidden />)}
              {hidden > 0 && (
                <button type="button" className={s.more} onClick={() => openDay(day)}>
                  {t.month.more(hidden)}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
