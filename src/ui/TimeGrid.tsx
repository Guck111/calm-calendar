import { useUnit } from "effector-react";
import { isRtl, t, uses12h } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { $calendarById, $writableCalendars } from "@/model/calendars";
import type { CalendarEvent } from "@/shared/api/types";
import { shiftEvent, snap, type DragMode } from "@/shared/lib/drag";
import { $opened, eventMoved, eventOpened, slotClicked } from "@/model/editor";
import { $conflicts, $events } from "@/model/events";
import { $cursor, $now, $today, $view, dayOpened } from "@/model/view";
import {
  formatDayNumber,
  formatFullDate,
  formatHour,
  formatSpan as travelSpan,
  formatClock,
  formatTime,
  formatWeekdayShort,
  isSameDay,
  localTimeZone,
  MINUTES_IN_DAY,
  minutesOfDay,
  startOfDay,
  viewDays,
  viewTitle,
  toDateKey,
  addMinutes,
} from "@/shared/lib/date";
import { travelOf } from "@/shared/lib/conflicts";
import { eventsForDay, isAllDayLike, layoutDay } from "@/shared/lib/layout";
import { tasksForDay } from "@/shared/lib/tasks";
import { isWeekend } from "@/shared/lib/free";
import { $gridTasks } from "@/model/tasks";
import { $taskDragging, $taskDrop } from "@/model/task-drag";
import { soundPlayed } from "@/model/ui-sound";
import { TASK_EVENT_MINUTES } from "@/shared/lib/task-drop";
import { TaskChip, byDone } from "./TaskChip";
import { zoneHours, zoneLabel, zoneShort } from "@/shared/lib/tz";
import { $secondZone } from "@/model/zones";
import { cx } from "./Button";
import { eventStyle } from "./eventColor";
import { EventTitle } from "./EventTitle";
import { Bell, Repeat, Warning } from "./icons";
import { useReducedMotion, useSprings, type Offset } from "./useSprings";
import { swallowClickOfRelease, swallowNextClick } from "./swallowClick";
import s from "./TimeGrid.module.css";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const SNAP_MINUTES = 30;
/** shorter events are one row: the title and the start time */
const SHORT_MINUTES = 45;
const HOUR_MINUTES = 60;
/** width of the hours column */
const GUTTER = 56;
const WIDE_GUTTER = 88;

/** short time zone name above its hours column, full name in the tooltip */
const ZoneHead = ({ zone, at }: { zone: string; at: Date }) => (
  <div className={s.zoneHead} title={zoneLabel(zone, at)}>
    {zoneShort(zone, at)}
  </div>
);

/** mouse movement after which a click counts as a drag */
const DRAG_THRESHOLD = 4;

/** where a part of an event stands in its day column */
const placeOf = (startMin: number, endMin: number, column: number, count: number) => ({
  top: `${(startMin / MINUTES_IN_DAY) * 100}%`,
  bottom: `${((MINUTES_IN_DAY - endMin) / MINUTES_IN_DAY) * 100}%`,
  insetInlineStart: `${(column / count) * 100}%`,
  insetInlineEnd: `${((count - column - 1) / count) * 100}%`,
});

/** the elements of a lifted or springing event: its tile and its travel stripe */
const motionOf = (body: HTMLElement, key: string) =>
  [...body.querySelectorAll<HTMLElement>("[data-motion-key]")].filter((el) => el.dataset.motionKey === key);

/** the offset a lifted event (read from the grid body) or a springing one is drawn at */
const setOffset = (el: HTMLElement, { x, y }: Offset) => {
  el.style.setProperty("--drag-x", `${x}px`);
  el.style.setProperty("--drag-y", `${y}px`);
};

const centre = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

type Drag = {
  event: CalendarEvent;
  mode: DragMode;
  x0: number;
  y0: number;
  minutes: number;
  days: number;
  moved: boolean;
};

export const TimeGrid = () => {
  const [view, cursor, today, now, events, calendars, conflicts] = useUnit([
    $view,
    $cursor,
    $today,
    $now,
    $events,
    $calendarById,
    $conflicts,
  ]);
  const [openEvent, createAt, openDay, move, writable, opened] = useUnit([
    eventOpened,
    slotClicked,
    dayOpened,
    eventMoved,
    $writableCalendars,
    $opened,
  ]);
  const days = viewDays(view, cursor);
  const tasks = useUnit($gridTasks);
  const [taskDragging, taskDrop] = useUnit([$taskDragging, $taskDrop]);
  const play = useUnit(soundPlayed);
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // the grid body is always on screen while an event springs
  const { settling, offset, release, stop } = useSprings((key, at) =>
    motionOf(bodyRef.current as HTMLDivElement, key).forEach((el) => setOffset(el, at)),
  );
  const reducedMotion = useReducedMotion();
  const editable = new Set(writable.map((c) => c.id));
  const secondZone = useUnit($secondZone);
  const refDay = days.find((d) => isSameDay(d, today)) ?? days[0];
  const gutters = secondZone ? 2 : 1;
  const secondHours = secondZone ? zoneHours(refDay, secondZone) : null;
  const secondGutter = uses12h() && secondHours?.some(({ minute }) => minute) ? WIDE_GUTTER : GUTTER;
  const gutterWidth = GUTTER + (secondZone ? secondGutter : 0);

  /** a moved event lifts and follows the mouse; reduce motion keeps it in its slot */
  const lifting = drag?.moved === true && drag.mode === "move" && !reducedMotion;
  const landing = drag?.moved ? { key: drag.event.key, ...shiftEvent(drag.event, drag.mode, drag.minutes, drag.days) } : null;
  const landed = landing ? events.map((e) => (e.key === landing.key ? { ...e, ...landing } : e)) : events;
  // a lifted event keeps its place and only its slot shows the new one; otherwise the event steps there itself
  const shown = lifting ? events : landed;

  const startDrag = (event: CalendarEvent, mode: DragMode) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !editable.has(event.calendarId)) return;
    e.stopPropagation();
    e.preventDefault();
    setDrag({ event, mode, x0: e.clientX, y0: e.clientY, minutes: 0, days: 0, moved: false });
  };

  // listen to the whole window: when moving to another day the event block is recreated in another column
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: globalThis.PointerEvent) => {
      const d = dragRef.current;
      if (!d || !bodyRef.current) return;
      const rect = bodyRef.current.getBoundingClientRect();
      const dx = e.clientX - d.x0;
      const dy = e.clientY - d.y0;
      const moved = d.moved || Math.hypot(dx, dy) > DRAG_THRESHOLD;
      if (moved && !d.moved) {
        stop(d.event.key);
        play("pick");
      }
      // a lifted event reads from the grid body how far the mouse went
      setOffset(bodyRef.current, { x: dx, y: dy });
      const columnWidth = (rect.width - gutterWidth) / days.length;
      const minutes = snap((dy / rect.height) * MINUTES_IN_DAY);
      // in right-to-left the days go the other way
      const dayShift = d.mode === "move" ? Math.round((isRtl() ? -dx : dx) / columnWidth) : 0;
      // Stryker disable next-line ConditionalExpression: drawing the same drag again changes nothing on screen
      if (moved !== d.moved || minutes !== d.minutes || dayShift !== d.days) {
        // the end moves with every new slot, whether the event is moved or stretched
        const slotEnd = (m: number, days: number) => shiftEvent(d.event, d.mode, m, days).end.getTime();
        if (d.moved && slotEnd(minutes, dayShift) !== slotEnd(d.minutes, d.days)) play("tick");
        setDrag({ ...d, moved, minutes, days: dayShift });
      }
    };
    const onUp = () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      swallowNextClick();
      if (!d.moved) {
        openEvent(d.event);
        return;
      }
      play("drop");
      // a lifted event springs from where it was into its slot, if the slot is on screen
      const grid = bodyRef.current as HTMLDivElement;
      const tile = motionOf(grid, d.event.key).find((el) => el instanceof HTMLButtonElement);
      const slot = grid.querySelector("[data-drag-slot]");
      if (tile && slot) {
        const [from, to] = [centre(tile), centre(slot)];
        release(d.event.key, from.x - to.x, from.y - to.y);
      }
      if (d.minutes === 0 && d.days === 0) return;
      move({ event: d.event, ...shiftEvent(d.event, d.mode, d.minutes, d.days) });
    };
    const cancel = () => {
      setDrag(null);
      swallowClickOfRelease();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && cancel();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", onKey);
    };
  }, [dragging, days.length, gutterWidth, move, openEvent, play]);

  // on open scroll to 7 am, and if today is on screen and it's already evening — closer to the current hour
  const todayIndex = days.findIndex((d) => isSameDay(d, today));
  const showsToday = todayIndex >= 0;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const hour = parseFloat(getComputedStyle(el).getPropertyValue("--hour")) || 52;
    const target = showsToday ? Math.min(Math.max(7, new Date().getHours() - 2), 16) : 7;
    el.scrollTop = hour * target - 8;
  }, [view, showsToday]);

  const onColumnClick = (day: Date) => (e: MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = ((e.clientY - rect.top) / rect.height) * MINUTES_IN_DAY;
    const snapped = Math.floor(minutes / SNAP_MINUTES) * SNAP_MINUTES;
    const start = startOfDay(day);
    start.setMinutes(Math.min(snapped, MINUTES_IN_DAY - SNAP_MINUTES));
    createAt({ start });
  };

  const allDayRows = days.map((d) => eventsForDay(shown, d).filter(isAllDayLike));
  const taskRows = days.map((d) => tasksForDay(tasks, d).sort(byDone));
  // a task being dragged needs the row to land on, also in a week that has nothing in it
  const hasAllDay = taskDragging || allDayRows.some((r) => r.length) || taskRows.some((r) => r.length);
  const columns = { gridTemplateColumns: `${secondZone ? `${secondGutter}px ` : ""}${GUTTER}px repeat(${days.length}, minmax(0, 1fr))` };
  // the second time zone offset is taken for today if it's on screen, otherwise for the first day
  const systemZone = localTimeZone();
  const nowTop = `${(minutesOfDay(now) / MINUTES_IN_DAY) * 100}%`;
  /** how much of a day is behind: a past day whole, today up to now, a later day nothing */
  const pastShare = (day: Date) => (day < today ? "100%" : isSameDay(day, today) ? nowTop : null);
  const lampStyle = {
    insetInlineStart: gutterWidth,
    "--now-top": nowTop,
    "--today-from": `${(todayIndex / days.length) * 100}%`,
    "--today-to": `${((todayIndex + 1) / days.length) * 100}%`,
  } as CSSProperties;

  return (
    <div className={cx(s.wrap, view === "day" && s.single)}>
      <div className={s.head} style={columns}>
        {secondZone ? (
          <>
            <ZoneHead zone={secondZone} at={refDay} />
            <ZoneHead zone={systemZone} at={refDay} />
          </>
        ) : (
          <div />
        )}
        {days.map((d) => (
          <button
            type="button"
            key={d.getTime()}
            className={cx(s.dayHead, isSameDay(d, today) && s.today, d < today && s.pastDay, isWeekend(d) && s.weekend)}
            onClick={() => openDay(d)}
            aria-label={formatFullDate(d)}
            aria-current={isSameDay(d, today) ? "date" : undefined}
            disabled={view === "day"}
            data-stays-off=""
          >
            <span className={s.weekday}>
              <span>{formatWeekdayShort(d)}</span>
              {isSameDay(d, today) && <span>{` · ${t.common.today}`}</span>}
            </span>
            <span className={s.date}>{formatDayNumber(d)}</span>
          </button>
        ))}
      </div>

      {hasAllDay && (
        <div className={s.allDay} style={columns}>
          <div className={s.allDayLabel} style={{ gridColumn: `span ${gutters}` }}>
            {t.common.allDayLower}
          </div>
          {allDayRows.map((list, i) => (
            <div
              key={days[i].getTime()}
              className={cx(s.allDayCell, taskDrop?.kind === "day" && taskDrop.day === toDateKey(days[i]) && s.dropOver)}
              data-drop-day={toDateKey(days[i])}
              role="group"
              aria-label={formatFullDate(days[i])}
              data-drop-over={taskDrop?.kind === "day" && taskDrop.day === toDateKey(days[i])}
            >
              {list.map((e) => (
                <button
                  type="button"
                  key={e.key}
                  className={cx(s.allDayEvent, e.end <= now && s.past)}
                  style={eventStyle(calendars.get(e.calendarId), e)}
                  onClick={() => openEvent(e)}
                  title={titleOf(e)}
                  data-event-key={e.key}
                >
                  {e.remindInQuiet && !e.allDay && (
                    <span className={s.allDayMark} role="img" aria-label={t.remind.inQuiet} title={t.remind.inQuiet}>
                      <Bell size={11} />
                    </span>
                  )}
                  <span className={s.ellipsis}>
                    <EventTitle event={e} />
                  </span>
                </button>
              ))}
              {taskRows[i].map((task) => (
                <TaskChip key={task.key} task={task} />
              ))}
            </div>
          ))}
        </div>
      )}

      {/* a week without events has nothing to press, and the browser stops at the hours themselves */}
      <div className={s.scroll} ref={scrollRef} role="group" aria-label={viewTitle(view, cursor)}>
        <div className={cx(s.body, drag?.moved && s.dragging)} style={columns} ref={bodyRef}>
          {secondHours && (
            <div className={cx(s.hours, s.secondHours)} aria-label={zoneLabel(secondZone as string, refDay)}>
              {secondHours.map(({ hour, minute }, h) => (
                <span key={h} className={s.hour}>
                  {h > 0 && (minute === 0 ? formatHour(hour) : formatTime(new Date(2000, 0, 1, hour, minute)))}
                </span>
              ))}
            </div>
          )}
          <div className={s.hours}>
            {HOURS.map((h) => (
              <span
                key={h}
                className={s.hour}
                style={showsToday ? ({ "--from-now": minutesOfDay(now) - h * HOUR_MINUTES } as CSSProperties) : undefined}
              >
                {h > 0 && formatHour(h)}
              </span>
            ))}
            {showsToday && (
              <span className={s.nowBadge} style={{ "--now-top": nowTop } as CSSProperties} aria-hidden>
                {formatClock(now).time}
              </span>
            )}
          </div>
          {showsToday && (
            <>
              <div className={s.lamp} style={lampStyle} aria-hidden>
                <div className={s.nowLine} />
              </div>
              <div className={cx(s.lamp, s.lampGlow)} style={lampStyle} aria-hidden>
                <div className={s.nowHalo} />
              </div>
            </>
          )}
          {days.map((day) => {
            const isToday = isSameDay(day, today);
            const past = pastShare(day);
            const slot = lifting ? layoutDay(landed, day).find(({ event }) => event.key === drag.event.key) : undefined;
            return (
              // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- a press on an empty hour is for the mouse, the keyboard has N and Create
              <div
                key={day.getTime()}
                className={cx(s.column, isToday && s.todayColumn)}
                onClick={onColumnClick(day)}
                // a dragged task dropped here becomes an event at that time
                data-drop-time={toDateKey(day)}
                role="group"
                aria-label={formatFullDate(day)}
              >
                {past && <div className={cx(s.pastVeil, isToday && s.veilToNow)} style={{ height: past }} />}
                {taskDrop?.kind === "time" && taskDrop.day === toDateKey(day) && (
                  <div
                    className={s.taskGhost}
                    data-task-ghost=""
                    style={{
                      top: `${(taskDrop.minutes / MINUTES_IN_DAY) * 100}%`,
                      height: `${(TASK_EVENT_MINUTES / MINUTES_IN_DAY) * 100}%`,
                    }}
                  >
                    {formatTime(addMinutes(startOfDay(day), taskDrop.minutes))}–
                    {formatTime(addMinutes(startOfDay(day), taskDrop.minutes + TASK_EVENT_MINUTES))}
                  </div>
                )}
                {slot && (
                  <div
                    className={cx(s.slot, slot.endMin - slot.startMin < SHORT_MINUTES && s.short)}
                    style={{
                      ...eventStyle(calendars.get(slot.event.calendarId), slot.event),
                      ...placeOf(slot.startMin, slot.endMin, slot.column, slot.columns),
                    }}
                    data-drag-slot=""
                    aria-hidden
                  />
                )}
                {layoutDay(shown, day).flatMap(({ event, startMin, endMin, column, columns: count }) => {
                  const lifted = lifting && drag.event.key === event.key;
                  const settle = settling.has(event.key) ? offset(event.key) : undefined;
                  const motion = settle && ({ "--drag-x": `${settle.x}px`, "--drag-y": `${settle.y}px` } as CSSProperties);
                  const motionState = lifted ? "lifted" : settle ? "settling" : undefined;
                  const short = endMin - startMin < SHORT_MINUTES;
                  const medium = !short && endMin - startMin < HOUR_MINUTES;
                  const canDrag = editable.has(event.calendarId);
                  const isDragged = drag?.moved && drag.event.key === event.key;
                  const told = (isDragged && landing) || event;
                  const stretched = isDragged && drag.mode === "resize";
                  const startOnly = short && event.start >= day && !stretched;
                  const clash = conflicts.get(event.key);
                  const clashText = clash && t.accounts.conflict(clash.map(titleOf).join(", "));
                  const sides = {
                    insetInlineStart: `${(column / count) * 100}%`,
                    insetInlineEnd: `${((count - column - 1) / count) * 100}%`,
                  };
                  // travel to the event: a hatched stripe above it, within this day
                  const travel = travelOf(event);
                  const travelStart = Math.max(0, startMin - travel);
                  return [
                    travelStart < startMin && (
                      <div
                        key={`${event.key}-travel`}
                        className={s.travel}
                        style={{
                          ...eventStyle(calendars.get(event.calendarId), event),
                          top: `${(travelStart / MINUTES_IN_DAY) * 100}%`,
                          height: `${((startMin - travelStart) / MINUTES_IN_DAY) * 100}%`,
                          ...sides,
                          ...motion,
                        }}
                        title={t.editor.travelLine(travelSpan(travel))}
                        data-motion={motionState}
                        data-motion-key={event.key}
                      >
                        {startMin - travelStart >= 20 && <span>{t.editor.onTheWay}</span>}
                      </div>
                    ),
                    <button
                      type="button"
                      key={event.key}
                      className={cx(
                        s.event,
                        short && s.short,
                        medium && s.medium,
                        opened?.key === event.key && s.selected,
                        canDrag && s.draggable,
                        isDragged && s.dragged,
                        stretched && s.stretched,
                        clash && s.conflict,
                        event.end <= now && s.past,
                      )}
                      style={{
                        ...eventStyle(calendars.get(event.calendarId), event),
                        top: `${(startMin / MINUTES_IN_DAY) * 100}%`,
                        bottom: `${((MINUTES_IN_DAY - endMin) / MINUTES_IN_DAY) * 100}%`,
                        ...sides,
                        ...motion,
                      }}
                      onPointerDown={startDrag(event, "move")}
                      // a mouse click on our own event is handled by dragging; here — keyboard and other people's calendars
                      onClick={(e) => (e.detail === 0 || !canDrag) && openEvent(event)}
                      data-event-key={event.key}
                      data-motion={motionState}
                      data-motion-key={event.key}
                      title={`${formatTime(event.start)}–${formatTime(event.end)} ${titleOf(event)}${clash ? `\n${clashText}` : ""}`}
                    >
                      <span className={s.eventTitle}>
                        {clash && (
                          <span className={s.clash} role="img" aria-label={clashText}>
                            <Warning size={11} />
                          </span>
                        )}
                        {event.recurring && <Repeat />}
                        {event.remindInQuiet && (
                          <span className={s.mark} role="img" aria-label={t.remind.inQuiet} title={t.remind.inQuiet}>
                            <Bell size={11} />
                          </span>
                        )}
                        <span className={s.ellipsis}>
                          <EventTitle event={event} />
                        </span>
                      </span>
                      <span className={s.eventTime}>
                        {startOnly ? formatTime(told.start) : `${formatTime(told.start)}–${formatTime(told.end)}`}
                      </span>
                      {canDrag && (
                        <span
                          className={s.resize}
                          onPointerDown={startDrag(event, "resize")}
                          aria-hidden
                        />
                      )}
                    </button>,
                  ];
                })}
                {isToday && <div className={s.nowSegment} style={{ top: nowTop }} />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
