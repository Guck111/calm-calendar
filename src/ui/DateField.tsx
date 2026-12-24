import { useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { locale, localeVersion, t } from "@/shared/i18n";
import {
  addDays,
  addMonths,
  formatDayNumber,
  formatFullDate,
  formatMonthYear,
  fromDateKey,
  isSameDay,
  isSameMonth,
  monthGrid,
  startOfDay,
  startOfMonth,
  startOfWeek,
  toDateKey,
  weekdayLabels,
} from "@/shared/lib/date";
import { displayDate, parseDate } from "@/shared/lib/date-input";
import { Button, cx } from "./Button";
import { CalendarDays, ChevronLeft, ChevronRight } from "./icons";
import { FIELD_POPUP, popupHost, useFieldPopup } from "./useFieldPopup";
import { useStateFor } from "./useStateFor";
import f from "./FieldPopup.module.css";
import s from "./DateField.module.css";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max"> & {
  /** "YYYY-MM-DD", as <input type="date"> has it; "" — no date, only with `optional` */
  value: string;
  /** only a date goes here, or "" for an `optional` field that was cleared */
  onChange: (value: string) => void;
  /** the earliest date that can be chosen, "YYYY-MM-DD" */
  min?: string;
  onRevert?: () => void;
  /** the field may stay empty: a task without a due date */
  optional?: boolean;
};

const today = () => startOfDay(new Date());

const weeksOf = (month: Date): Date[][] => {
  const days = monthGrid(month);
  return Array.from({ length: days.length / 7 }, (_, week) => days.slice(week * 7, week * 7 + 7));
};

/** A date field that shows the date as the region writes it in numbers and opens a calendar that starts the week
 *  on the day chosen in the settings, which the browser's own date field cannot follow. Typing works as in the
 *  time field: each text that reads as a date goes to the form; any other text stays in the field, the form
 *  keeps the date from before the typing and cannot be saved */
export const DateField = ({ value, onChange, min, onRevert, optional, className, onBlur, onKeyDown, disabled, ...rest }: Props) => {
  // under another language the typed day and month could be read the other way round
  const [typed, setTyped] = useStateFor<string>(() => locale);
  const [openedWith, setOpenedWith] = useState<string | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const before = useRef(value);
  /** the last date given to the form: the props may not have caught up yet when the focus comes back */
  const latest = useRef(value);
  latest.current = value;
  const given = useRef(value);
  const revert = useRef(onRevert);

  const allowed = (key: string) => !min || key >= min;
  /** what was typed → a date the form takes, "" for a cleared optional field, null for anything else */
  const read = (text: string): string | null => {
    if (optional && !text.trim()) return "";
    const key = parseDate(text, before.current ? fromDateKey(before.current) : today());
    return key && allowed(key) ? key : null;
  };
  const readable = typed === null ? null : read(typed);
  const invalid = typed !== null && readable === null;

  useLayoutEffect(() => {
    (input.current as HTMLInputElement).setCustomValidity(invalid ? t.errors.checkDateTime : "");
  }, [invalid]);

  useEffect(() => {
    if (value === given.current) return;
    given.current = value;
    setTyped(null);
  }, [value]);

  const commit = (key: string) => {
    if (key === latest.current) return;
    latest.current = key;
    given.current = key;
    onChange(key);
  };

  useLayoutEffect(() => {
    if (readable === null || readable === given.current) return;
    commit(readable);
    setTyped(null);
  }, [readable]);

  const show = () => {
    revert.current = onRevert;
    setTyped(null);
    setOpenedWith(latest.current);
  };

  const close = (refocus: boolean) => {
    setOpenedWith(null);
    // without a scroll: a scroll of the page may be what closed it
    // Stryker disable next-line OptionalChaining: what calls it is only there next to the mounted field
    if (refocus) input.current?.focus({ preventScroll: true });
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    // Alt+↓ and F4 open the calendar, as in the browser's field
    if ((e.key === "ArrowDown" && e.altKey) || e.key === "F4") {
      e.preventDefault();
      return show();
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    // ↑ and ↓ move the date by a day, with Shift by a week
    e.preventDefault();
    const current = (typed === null ? null : read(typed)) || value || toDateKey(today());
    const next = toDateKey(addDays(fromDateKey(current), (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 7 : 1)));
    setTyped(null);
    // a date before the earliest one, as after the start of a series moved past its end, steps up to it
    commit(allowed(next) ? next : (min as string));
  };

  const shown = typed ?? displayDate(value);

  return (
    <span ref={wrap} className={f.wrap}>
      <input
        {...rest}
        ref={input}
        type="text"
        data-date-field
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        className={cx(f.field, s.date, className)}
        value={shown}
        aria-invalid={invalid || undefined}
        // the button beside it is for the mouse
        aria-keyshortcuts="Alt+ArrowDown"
        onChange={(e) => {
          if (typed === null) before.current = latest.current;
          setTyped(e.target.value);
          commit(read(e.target.value) ?? before.current);
        }}
        onKeyDown={onKey}
        onBlur={(e) => {
          if (!invalid) setTyped(null);
          onBlur?.(e);
        }}
      />
      {shown === "" && (
        <span aria-hidden className={s.example}>
          {displayDate(`${today().getFullYear()}-12-31`)}
        </span>
      )}
      <button
        type="button"
        className={f.trigger}
        tabIndex={-1}
        disabled={disabled}
        aria-label={t.common.chooseDate}
        aria-expanded={openedWith !== null}
        aria-haspopup="grid"
        // a press does not take the focus from the field, as the browser's calendar button does not
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (openedWith !== null ? close(true) : show())}
      >
        <CalendarDays size={14} />
      </button>
      {openedWith !== null && wrap.current && (
        <Calendar
          anchor={wrap.current}
          value={value}
          onRevert={() => (revert.current ? revert.current() : commit(openedWith))}
          min={min}
          onPick={commit}
          onClose={close}
        />
      )}
    </span>
  );
};

type CalendarProps = {
  /** the field with its button: the calendar stands under it */
  anchor: HTMLElement;
  value: string;
  min?: string;
  onPick: (key: string) => void;
  onRevert: () => void;
  onClose: (refocus: boolean) => void;
};

/** The calendar under the field: a month that starts the week on the chosen day, as the mini month does.
 *  A click on a day chooses it and closes; the arrows choose at once, Page Up and Page Down go a month, T goes to today,
 *  Enter and Space choose the focused day and close, "Today" chooses today and closes, Tab closes, Esc closes with
 *  the date it opened with */
const Calendar = ({ anchor, value, min, onPick, onRevert, onClose }: CalendarProps) => {
  const { root, rtl, placed, style } = useFieldPopup(anchor, onClose);
  const now = today();
  const chosen = value ? fromDateKey(value) : null;
  const earliest = min ? fromDateKey(min) : null;
  const notBeforeEarliest = (d: Date): Date => new Date(Math.max(d.getTime(), (earliest ?? d).getTime()));
  /** the day that has the focus in the grid: at first the chosen one, or today; never one that cannot be chosen,
   *  unless a screen reader takes the focus there */
  const [focusDay, setFocusDay] = useState<Date>(() => notBeforeEarliest(chosen ?? now));
  const [month, setMonth] = useState(() => startOfMonth(focusDay));
  /** Win+Space and Ctrl+Alt+Space belong to Windows and to quick add, yet their released space bar arrives here */
  const spacePressed = useRef(false);
  const allowed = (d: Date) => !min || toDateKey(d) >= min;

  /** ‹ and › turn the month and take the focused day with them, without choosing it */
  const turn = (months: number) => focusIn(notBeforeEarliest(addMonths(focusDay, months)));
  const firstMonth = earliest !== null && month <= startOfMonth(earliest);

  const focusIn = (d: Date) => {
    setFocusDay(d);
    setMonth(startOfMonth(d));
  };

  // the focused day takes the focus once the calendar is in place, after each move and when the weeks are laid out anew
  useEffect(() => {
    if (!placed) return;
    // Stryker disable next-line OptionalChaining: the effect runs after mount, and the focused day is always in its month
    root.current?.querySelector<HTMLElement>(`[data-day="${toDateKey(focusDay)}"]`)?.focus({ preventScroll: true });
  }, [placed, focusDay, month, root, localeVersion]);

  const choose = (d: Date) => {
    if (!allowed(d)) return;
    onPick(toDateKey(d));
    focusIn(d);
  };

  const chooseAndClose = (d: Date) => {
    if (!allowed(d)) return;
    choose(d);
    onClose(true);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = (days: number) => choose(addDays(focusDay, days));
    const side = rtl ? -1 : 1;
    if (e.key === "Tab") return onClose(true);
    const action: Record<string, () => void> = {
      ArrowRight: () => by(side),
      ArrowLeft: () => by(-side),
      ArrowDown: () => by(7),
      ArrowUp: () => by(-7),
      Home: () => choose(startOfWeek(focusDay)),
      End: () => choose(addDays(startOfWeek(focusDay), 6)),
      PageDown: () => choose(addMonths(focusDay, 1)),
      PageUp: () => choose(addMonths(focusDay, -1)),
      Enter: () => chooseAndClose(focusDay),
      KeyT: () => choose(now),
      Escape: () => {
        onRevert();
        onClose(true);
      },
    };
    const key = e.code === "KeyT" && !e.ctrlKey && !e.metaKey && !e.altKey ? e.code : e.key;
    if (!action[key]) return;
    e.preventDefault();
    // Esc and Enter belong to the calendar here, not to the form under it
    e.stopPropagation();
    action[key]();
  };

  return createPortal(
    <div
      ref={root}
      // Stryker disable next-line StringLiteral: the mark is looked up by its name, whatever its value
      {...{ [FIELD_POPUP]: "" }}
      className={cx(f.popup, s.calendar)}
      // a press on its gaps, headings or disabled parts keeps the focus where it is, so the keys keep working
      onMouseDown={(e) => e.preventDefault()}
      role="application"
      aria-label={t.common.chooseDate}
      dir={rtl ? "rtl" : undefined}
      style={style}
      onKeyDown={onKey}
    >
      <div className={s.head}>
        <span className={s.month}>{formatMonthYear(month)}</span>
        <Button variant="ghost" icon tabIndex={-1} disabled={firstMonth} onClick={() => turn(-1)} aria-label={t.common.prevMonth}>
          <ChevronLeft size={14} />
        </Button>
        <Button variant="ghost" icon tabIndex={-1} onClick={() => turn(1)} aria-label={t.common.nextMonth}>
          <ChevronRight size={14} />
        </Button>
      </div>
      <div
        role="grid"
        aria-label={formatMonthYear(month)}
        className={s.grid}
        onKeyDown={(e) => {
          if (e.key !== " ") return;
          e.preventDefault();
          if (!e.repeat) spacePressed.current = !e.ctrlKey && !e.altKey && !e.metaKey;
        }}
        onKeyUp={(e) => e.key === " " && spacePressed.current && chooseAndClose(focusDay)}
        onBlur={() => {
          spacePressed.current = false;
        }}
      >
        <div className={s.week} aria-hidden>
          {weekdayLabels("narrow").map((d, i) => (
            <span key={i} className={s.weekday}>
              {d}
            </span>
          ))}
        </div>
        {weeksOf(month).map((week) => (
          <div key={week[0].getTime()} role="row" className={s.week}>
            {week.map((d) => {
              const isChosen = chosen !== null && isSameDay(d, chosen);
              return (
                <div
                  key={d.getTime()}
                  role="gridcell"
                  data-day={toDateKey(d)}
                  tabIndex={isSameDay(d, focusDay) ? 0 : -1}
                  aria-disabled={!allowed(d) || undefined}
                  aria-label={formatFullDate(d)}
                  aria-selected={isChosen || undefined}
                  aria-current={isSameDay(d, now) ? "date" : undefined}
                  className={cx(s.day, !isSameMonth(d, month) && s.outside, isSameDay(d, now) && s.today, isChosen && s.chosen)}
                  onFocus={() => setFocusDay(d)}
                  onClick={() => chooseAndClose(d)}
                >
                  {formatDayNumber(d)}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className={s.foot}>
        <button
          type="button"
          className={s.todayButton}
          tabIndex={-1}
          disabled={!allowed(now)}
          onClick={() => chooseAndClose(now)}
        >
          {t.common.today}
        </button>
      </div>
    </div>,
    popupHost(anchor),
  );
};
