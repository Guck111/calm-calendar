// Agenda for today and tomorrow: opens on left click on the tray icon
// (Windows 11 removed events from the taskbar clock). Data is the same model as the widget's.
import { isDemo } from "@/shared/api/demo";
import { useUnit } from "effector-react";
import { useEffect, type CSSProperties } from "react";
import { invoke } from "@/shared/api/invoke";
import { inTauri, openMain, subscribe } from "@/shared/api/bus";
import { openExternal } from "@/shared/api/open";
import type { ShownEvent } from "@/shared/api/schedule";
import { t } from "@/shared/i18n";
import { formatTimeRange, formatWeekdayDayMonth, toDateKey } from "@/shared/lib/date";
import { isJoinable } from "@/shared/lib/meeting";
import { titleOf } from "@/shared/lib/title";
import { cx } from "@/ui/Button";
import { Video } from "@/ui/icons";
import g from "@/ui/WindowGlass.module.css";
import { EVENT_COLORS } from "@/shared/lib/colors";
import { $colors, $loadFailed, $loading, $now, $signedIn, $status, $statusUnread, $tasks, $tasksWaiting, $upcoming, minuteTicked, refreshRequested, windowShown } from "@/widget/model";
import { $offlineText } from "@/model/connection";
import { DueTasks, TaskError } from "@/widget/DueTasks";
import { useSmallWindow } from "@/widget/useSmallWindow";
import { agendaDays, isNow, isPast } from "./agenda";
import s from "./Agenda.module.css";

const hide = () => {
  if (inTauri) void invoke("hide_agenda");
};

const open = (date?: string) => {
  openMain(date);
  hide();
};

const when = (e: ShownEvent, day: Date): string => {
  if (e.allDay || (e.start <= day && e.end.getTime() - day.getTime() >= 86_400_000)) return t.common.allDay;
  return formatTimeRange(e.start, e.end);
};

export const AgendaWindow = () => {
  const [tick, refresh, shown] = useUnit([minuteTicked, refreshRequested, windowShown]);
  const [status, unread, signedIn, now, events, colors, failed, loading, tasks, tasksWaiting] = useUnit([
    $status,
    $statusUnread,
    $signedIn,
    $now,
    $upcoming,
    $colors,
    $loadFailed,
    $loading,
    $tasks,
    $tasksWaiting,
  ]);

  const offline = useUnit($offlineText);
  useSmallWindow({ schedule: true });

  useEffect(() => {
    // current time on every show; the main window sends fresh events by itself
    const offShown = subscribe("agenda-shown", () => {
      tick(new Date());
      shown();
    });
    const timer = window.setInterval(() => tick(new Date()), 30_000);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("keydown", onKey);
    return () => {
      offShown();
      window.clearInterval(timer);
      window.removeEventListener("keydown", onKey);
    };
  },
  // Stryker disable next-line ArrayDeclaration: the unit never changes, so any list runs the effect once
  [tick, shown]);

  const color = (e: ShownEvent) =>
    ({ "--c": (e.colorId && EVENT_COLORS[e.colorId]) || colors[e.calendarId] || "var(--accent)" }) as CSSProperties;
  const days = agendaDays(events, now, tasks);

  return (
    <div className={cx(g.glass, s.panel)}>
      {isDemo(status) && <p className={s.note}>{t.demo.label}</p>}
      {(status ? signedIn && failed : unread) && (
        <button type="button" className={cx(s.note, s.failed)} onClick={() => refresh()}>
          {t.widget.loadFailed}
        </button>
      )}
      {signedIn && offline && <p className={s.note}>{offline}</p>}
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
              {!list.length && !dayTasks.length ? !failed && (
                <p className={s.note}>{loading || tasksWaiting ? t.common.loading : t.agenda.empty}</p>
              ) : !list.length ? null : (
                <ul className={s.events}>
                  {list.map((e) => {
                    const join = e.meeting && isJoinable(e.start, e.end, now) ? e.meeting : undefined;
                    return (
                      <li key={e.key} className={cx(s.row, isPast(e, now) && s.past, isNow(e, now) && s.now)} style={color(e)}>
                        <button type="button" className={s.event} onClick={() => open(toDateKey(day))}>
                          <span className={s.when}>{when(e, day)}</span>
                          <span className={s.title}>{titleOf(e)}</span>
                        </button>
                        {join && (
                          <button type="button" className={s.join} onClick={() => void openExternal(join.url)} title={t.meeting.joinTitle(join.provider)}>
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
      <button type="button" className={s.footer} onClick={() => open()}>
        {t.common.openCalendar}
      </button>
    </div>
  );
};
