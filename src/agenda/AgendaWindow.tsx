// Agenda for today and tomorrow: opens on left click on the tray icon
// (Windows 11 removed events from the taskbar clock). Data is the same model as the widget's.
import { useUnit } from "effector-react";
import { useEffect, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { inTauri, openMain, subscribe } from "../shared/api/bus";
import { openExternal } from "../shared/api/open";
import type { CalendarEvent } from "../shared/api/types";
import { t } from "../shared/i18n";
import { formatTime, formatWeekdayDayMonth, toDateKey } from "../shared/lib/date";
import { isJoinable } from "../shared/lib/meeting";
import { cx } from "../ui/Button";
import { Video } from "../ui/icons";
import { EVENT_COLORS } from "../shared/lib/colors";
import { $colors, $loading, $now, $signedIn, $status, $tasks, $upcoming, authChanged, minuteTicked, refreshRequested, tasksRefreshRequested, widgetStarted } from "../widget/model";
import { DueTasks, TaskError } from "../widget/DueTasks";
import { agendaDays, isNow, isPast } from "./agenda";
import s from "./Agenda.module.css";

const hide = () => {
  if (inTauri) void invoke("hide_agenda");
};

const open = (date?: string) => {
  openMain(date);
  hide();
};

const when = (e: CalendarEvent, day: Date): string => {
  if (e.allDay || (e.start <= day && e.end.getTime() - day.getTime() >= 86_400_000)) return t.common.allDay;
  return `${formatTime(e.start)}–${formatTime(e.end)}`;
};

export const AgendaWindow = () => {
  const [start, tick, refresh, onAuth, refreshTasks] = useUnit([widgetStarted, minuteTicked, refreshRequested, authChanged, tasksRefreshRequested]);
  const [status, signedIn, now, events, colors, loading, tasks] = useUnit([$status, $signedIn, $now, $upcoming, $colors, $loading, $tasks]);

  useEffect(() => {
    start();
    // fresh data and current time on every show
    const offShown = subscribe("agenda-shown", () => {
      tick(new Date());
      refresh();
    });
    const offEvents = subscribe("events-changed", () => refresh());
    const offAuth = subscribe("auth-changed", () => onAuth());
    const offTasks = subscribe("tasks-changed", () => refreshTasks());
    const timer = window.setInterval(() => tick(new Date()), 30_000);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("keydown", onKey);
    return () => {
      offShown();
      offEvents();
      offAuth();
      offTasks();
      window.clearInterval(timer);
      window.removeEventListener("keydown", onKey);
    };
  }, [start, tick, refresh, onAuth, refreshTasks]);

  const color = (e: CalendarEvent) =>
    ({ "--c": (e.colorId && EVENT_COLORS[e.colorId]) || colors[e.calendarId] || "var(--accent)" }) as CSSProperties;
  const days = agendaDays(events, now, tasks);

  return (
    <div className={s.panel}>
      <div className={s.scroll}>
        {!status ? null : !signedIn ? (
          <p className={s.note}>{t.widget.signInHint}</p>
        ) : (
          days.map(({ day, events: list, tasks: dayTasks }, i) => (
            <section key={day.getTime()} className={s.day}>
              <h2 className={s.dayTitle}>
                {i === 0 ? t.common.today : t.common.tomorrow}
                <span className={s.date}>{formatWeekdayDayMonth(day)}</span>
              </h2>
              {!list.length && !dayTasks.length ? (
                <p className={s.note}>{loading ? t.common.loading : t.agenda.empty}</p>
              ) : !list.length ? null : (
                <ul className={s.events}>
                  {list.map((e) => {
                    const join = e.meeting && isJoinable(e.start, e.end, now) ? e.meeting : undefined;
                    return (
                      <li key={e.key} className={cx(s.row, isPast(e, now) && s.past, isNow(e, now) && s.now)} style={color(e)}>
                        <button className={s.event} onClick={() => open(toDateKey(day))}>
                          <span className={s.when}>{when(e, day)}</span>
                          <span className={s.title}>{e.title}</span>
                        </button>
                        {join && (
                          <button className={s.join} onClick={() => void openExternal(join.url)} title={t.meeting.joinTitle(join.provider)}>
                            <Video size={13} /> {t.meeting.join}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <DueTasks tasks={dayTasks} today={day} onOpen={hide} />
            </section>
          ))
        )}
        <TaskError />
      </div>
      <button className={s.footer} onClick={() => open()}>
        {t.common.openCalendar}
      </button>
    </div>
  );
};
