import { isDemo } from "@/shared/api/demo";
import { useUnit } from "effector-react";
import { t } from "@/shared/i18n";
import { useEffect, useLayoutEffect, useRef, type CSSProperties, type MouseEvent, type RefObject } from "react";
import { openMain, inTauri } from "@/shared/api/bus";
import type { ShownEvent } from "@/shared/api/schedule";
import {
  formatDayNumber,
  formatFullDate,
  addDays,
  formatClock,
  periodLeadsClock,
  formatMonthYear,
  formatTime,
  formatWeekdayAndDate,
  formatWeekdayAndDateShort,
  formatWeekdayAndDay,
  isSameDay,
  isSameMonth,
  monthGrid,
  toDateKey,
  weekdayLabels,
} from "@/shared/lib/date";
import { overlapsDay } from "@/shared/lib/layout";
import { readJson, writeJson } from "@/shared/lib/storage";
import { cx } from "@/ui/Button";
import { ChevronLeft, ChevronRight, Grow, Shrink, Tasks, Video } from "@/ui/icons";
import { openExternal } from "@/shared/api/open";
import { isJoinable } from "@/shared/lib/meeting";
import { titleOf } from "@/shared/lib/title";
import { QuickAdd } from "@/ui/QuickAdd";
import { broadcast } from "@/shared/api/bus";
import { createAndShow } from "@/shared/api/quick-create";
import { track } from "@/shared/telemetry";
import { countdown } from "./countdown";
import { resizedPlace, type Held } from "./placement";
import { useCompact } from "./useCompact";
import { EVENT_COLORS } from "@/shared/lib/colors";
import { $offlineText } from "@/model/connection";
import {
  $calendars,
  $colors,
  $isCurrentMonth,
  $loadFailed,
  $loading,
  $month,
  $monthEvents,
  $now,
  $signedIn,
  $status,
  $statusUnread,
  $tasks,
  $today,
  $upcoming,
  minuteTicked,
  monthReset,
  monthShifted,
  refreshRequested,
} from "./model";
import { DueTasks, TaskError } from "./DueTasks";
import { useSmallWindow } from "./useSmallWindow";
import { MAX_EVENTS, MAX_TASKS } from "./limits";
import s from "./Widget.module.css";

const WIDTH = 300;
const PLACE_KEY = "calm.widgetPlace";

/** the day an event is listed under: one that started earlier is today's */
// Stryker disable next-line EqualityOperator: an event that starts at midnight today is today's either way
const shownDay = (e: ShownEvent, today: Date): Date => (e.start < today ? today : e.start);

const whenLabel = (e: ShownEvent, today: Date): string => {
  const day = shownDay(e, today);
  const dayLabel = isSameDay(day, today)
    ? t.common.today
    : isSameDay(day, addDays(today, 1))
      ? t.common.tomorrow
      : formatWeekdayAndDay(day);
  return e.allDay || e.start < today ? dayLabel : `${dayLabel} ${formatTime(e.start)}`;
};

/** the clock, the messages of the main window and fitting the window height to the content */
const useWidgetEffects = (cardRef: RefObject<HTMLDivElement | null>) => {
  const tick = useUnit(minuteTicked);
  useSmallWindow({ schedule: true, month: true });

  useEffect(() => {
    let interval: number | undefined;
    const timeout = window.setTimeout(() => {
      tick(new Date());
      interval = window.setInterval(() => tick(new Date()), 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, [tick]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !inTauri) return;
    let cancelled = false;
    // one at a time: each one reads where the window is after the previous one moved it
    let queue = Promise.resolve();
    const resize = async () => {
      const { getCurrentWindow, currentMonitor, LogicalSize, PhysicalPosition } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const height = Math.ceil(card.offsetHeight);
      const nextPlace = async () => {
        const [position, size, scale, monitor] = await Promise.all([win.outerPosition(), win.outerSize(), win.scaleFactor(), currentMonitor()]);
        const newHeight = Math.round(height * scale);
        if (!monitor || newHeight === size.height) return null;
        const { position: origin, size: room } = monitor.workArea;
        const widget = { x: position.x, top: position.y, height: size.height };
        const held = resizedPlace(widget, newHeight, { top: origin.y, height: room.height }, readJson<Held | null>(PLACE_KEY, null));
        // Stryker disable next-line EqualityOperator: equal heights returned above
        return { held, moves: held.top !== widget.top, shrinks: newHeight < widget.height };
      };
      const unmoved = (e: unknown) => console.warn("widget: the window refused to move", e);
      const next = await nextPlace().catch(unmoved);
      if (cancelled) return;
      const takeHeight = () => win.setSize(new LogicalSize(WIDTH, height));
      const takePlace = async () => {
        if (!next) return;
        if (next.moves) await win.setPosition(new PhysicalPosition(next.held.x, next.held.top));
        writeJson(PLACE_KEY, next.held);
      };
      // the taller of the two heights never hangs over the edge, where it could reach a screen with another scale
      if (next?.shrinks) await takeHeight();
      // the height matters more than the place: a window that won't move still grows
      await takePlace().catch(unmoved);
      if (!next?.shrinks) await takeHeight();
    };
    const observer = new ResizeObserver(() => {
      queue = queue.then(resize).catch((e) => console.warn("widget: the window refused the new height", e));
    });
    observer.observe(card);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [cardRef]);
};

/** dragging the window by any part of the card except buttons */
const startDrag = async (e: MouseEvent) => {
  if (e.button !== 0 || !inTauri || (e.target as HTMLElement).closest("button, input")) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().startDragging();
};

const Clock = ({ now }: { now: Date }) => {
  const clock = formatClock(now);
  const leads = periodLeadsClock();
  const period = clock.period && <span className={cx(s.period, leads && s.leading)}>{clock.period}</span>;
  return (
    <button type="button" className={s.clock} onClick={() => openMain()} title={t.common.openCalendar} aria-label={`${formatTime(now)}, ${t.common.openCalendar}`}>
      {leads && period}
      {clock.time}
      {!leads && period}
    </button>
  );
};

/** the next or current event with its countdown; "Join" goes under it, so the title keeps the width */
const NextEvent = ({ events, now }: { events: ShownEvent[]; now: Date }) => {
  const soon = countdown(events, now);
  if (!soon) return null;
  const join = soon.event.meeting && isJoinable(soon.event.start, soon.event.end, now) ? soon.event.meeting : undefined;
  return (
    <div className={s.countdown}>
      <span className={s.countdownLine}>
        <b className={s.countdownTitle}>{titleOf(soon)}</b> <span className={s.countdownText}>{soon.text}</span>
      </span>
      {join && (
        <button type="button" className={s.join} onClick={() => void openExternal(join.url)} title={t.meeting.joinTitle(join.provider)}>
          <Video size={13} /> {t.meeting.join}
        </button>
      )}
    </div>
  );
};

export const Widget = () => {
  const cardRef = useRef<HTMLDivElement>(null);
  useWidgetEffects(cardRef);
  const [compact, toggleCompact] = useCompact();
  const [refresh, shift, reset] = useUnit([refreshRequested, monthShifted, monthReset]);
  const offline = useUnit($offlineText);
  const [status, unread, signedIn, now, today, month, isCurrent, monthEvents, allUpcoming, colors, failed, loading, calendars, tasks] = useUnit([
    $status,
    $statusUnread,
    $signedIn,
    $now,
    $today,
    $month,
    $isCurrentMonth,
    $monthEvents,
    $upcoming,
    $colors,
    $loadFailed,
    $loading,
    $calendars,
    $tasks,
  ]);
  const writable = calendars.filter((c) => c.accessRole === "owner" || c.accessRole === "writer");
  const dueTasks = tasks.filter((x) => x.due! <= toDateKey(today));
  const signInHint = (
    <button type="button" className={s.note} onClick={() => openMain()}>
      {t.widget.signInHint}
    </button>
  );
  const corner = compact ? t.widget.expand : t.widget.collapse;
  const cornerButton = (
    <button type="button" className={s.corner} onClick={toggleCompact} title={corner} aria-label={corner}>
      {compact ? <Grow size={14} /> : <Shrink size={14} />}
    </button>
  );

  const days = monthGrid(month);
  const eventDays = new Set(
    days.filter((d) => monthEvents.some((e) => overlapsDay(e, d))).map((d) => d.getTime()),
  );
  const upcoming = allUpcoming
    .filter((e) => e.end > now)
    .sort((a, b) => a.start.getTime() - b.start.getTime() || Number(b.allDay) - Number(a.allDay))
    .slice(0, MAX_EVENTS);

  const color = (e: ShownEvent) =>
    ({ "--c": (e.colorId && EVENT_COLORS[e.colorId]) || colors[e.calendarId] || "var(--accent)" }) as CSSProperties;

  const loadFailed = (
    <button type="button" className={s.note} onClick={() => refresh()}>
      {t.widget.loadFailed}
    </button>
  );
  const notice = !status ? unread && loadFailed : !signedIn ? signInHint : failed && loadFailed;

  return (
    <div className={cx(s.card, compact && s.compact)} ref={cardRef} onMouseDown={(e) => void startDrag(e)}>
      {isDemo(status) && <button type="button" className={cx(s.note, s.demo)} onClick={() => { openMain(); broadcast("open-sign-in"); }}>{t.demo.label} · {t.widget.signInHint}</button>}
      {compact ? (
        <>
          <div className={s.clockRow}>
            <Clock now={now} />
            <span className={s.shortDate}>
              {formatWeekdayAndDateShort(now)}
            </span>
          </div>
          {cornerButton}
          <NextEvent events={allUpcoming} now={now} />
          {notice}
          {signedIn && dueTasks.length > 0 && (
            <button type="button" className={s.taskCount} onClick={toggleCompact}>
              <Tasks size={14} /> {t.widget.tasksToday(dueTasks.length)}
            </button>
          )}
          {offline && <div className={s.offline}>{offline}</div>}
        </>
      ) : (
        <>
          <Clock now={now} />
          {cornerButton}
          <div className={s.date}>
            {formatWeekdayAndDate(now)}
          </div>
          <NextEvent events={allUpcoming} now={now} />

          <div className={s.monthBar}>
            <button
              type="button"
              className={cx(s.month, !isCurrent && s.monthOther)}
              onClick={() => reset()}
              title={isCurrent ? undefined : t.widget.backToCurrentMonth}
              disabled={isCurrent}
              data-stays-off=""
              aria-live="polite"
            >
              {formatMonthYear(month)}
            </button>
            <button type="button" className={s.arrow} onClick={() => shift(-1)} aria-label={t.common.prevMonth}>
              <ChevronLeft size={14} />
            </button>
            <button type="button" className={s.arrow} onClick={() => shift(1)} aria-label={t.common.nextMonth}>
              <ChevronRight size={14} />
            </button>
          </div>
          <div className={s.grid}>
            {weekdayLabels("narrow").map((d, i) => (
              <span key={i} className={s.weekday}>
                {d}
              </span>
            ))}
            {days.map((d) => (
              <button
                type="button"
                key={d.getTime()}
                className={cx(s.day, !isSameMonth(d, month) && s.outside, isSameDay(d, today) && s.today)}
                onClick={() => openMain(toDateKey(d))}
                title={t.widget.openDay}
                aria-label={eventDays.has(d.getTime()) ? `${formatFullDate(d)}, ${t.widget.hasEvents}` : formatFullDate(d)}
                aria-current={isSameDay(d, today) ? "date" : undefined}
              >
                <span className={s.num}>{formatDayNumber(d)}</span>
                {eventDays.has(d.getTime()) && <i className={s.dot} />}
              </button>
            ))}
          </div>

          <div className={s.separator} />

          {notice}
          {!signedIn ? null : !upcoming.length ? !failed && (
            <div className={s.note}>{loading ? t.common.loading : t.widget.noUpcoming}</div>
          ) : (
            <ul className={s.events}>
              {upcoming.map((e) => {
                // 15 minutes before a meeting and while it's in progress — the "Join" button right in the row
                const join = e.meeting && isJoinable(e.start, e.end, now) ? e.meeting : undefined;
                return (
                  <li key={e.key}>
                    <button
                      type="button"
                      className={cx(s.event, join && s.withJoin)}
                      style={color(e)}
                      onClick={() => openMain(toDateKey(shownDay(e, today)))}
                    >
                      <span className={s.when}>{whenLabel(e, today)}</span>
                      <span className={s.title}>{titleOf(e)}</span>
                    </button>
                    {join && (
                      <button
                        type="button"
                        className={s.joinIcon}
                        onClick={() => void openExternal(join.url)}
                        title={t.meeting.joinTitle(join.provider)}
                        aria-label={t.meeting.joinTitle(join.provider)}
                      >
                        <Video size={13} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {signedIn && (
            <div className={s.tasks}>
              <DueTasks tasks={dueTasks} today={today} max={MAX_TASKS} />
              <TaskError />
            </div>
          )}

          {offline && <div className={s.offline}>{offline}</div>}
        </>
      )}
      {signedIn && (
        <div className={s.quick} hidden={compact}>
          <QuickAdd
            variant="widget"
            calendars={writable}
            onCreate={async (draft) => {
              // the main window reads the calendar again and sends what it got
              await createAndShow(draft, () => (inTauri ? broadcast("events-changed", { calendarId: draft.calendarId }) : refresh()));
              track("event_created", { via: "quick_add" });
            }}
            onExpand={(draft) => {
              openMain(draft.startDate);
              broadcast("open-draft", draft);
            }}
          />
        </div>
      )}
    </div>
  );
};

