import { useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../shared/i18n";
import {
  displayTime,
  keyOfMinutes,
  minutesOfKey,
  parseTime,
  pickerColumns,
  stepTime,
  withPart,
  type PickerColumn,
} from "../shared/lib/time-input";
import { cx } from "./Button";
import { Clock } from "./icons";
import s from "./TimeField.module.css";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "step"> & {
  /** "HH:MM", as <input type="time"> has it */
  value: string;
  /** only a time goes here, never an empty or half-typed value */
  onChange: (value: string) => void;
  /** minutes the arrow keys and the list's minutes move by; Shift moves the time by an hour */
  step?: number;
};

/** A time field in the app's format, 12 or 24 hours as in the settings, which the browser's own field
 *  cannot follow. Like the browser's field it has a clock that opens a list of hours and minutes.
 *  What is typed stays as typed until the field is left; each time it reads as a time, the time goes to
 *  the form, as the browser's field does while its parts are typed. Typing that ends in something that is not
 *  a time brings back the time the field had when it took the focus */
export const TimeField = ({ value, onChange, step = 1, className, onBlur, onFocus, onKeyDown, disabled, ...rest }: Props) => {
  const [typed, setTyped] = useState<string | null>(null);
  /** the time when the field took the focus: typing that ends in something that is not a time brings it back */
  const before = useRef(value);
  /** the last time given to the form: the props may not have caught up yet when the focus comes back from the list */
  const latest = useRef(value);
  latest.current = value;
  /** the value the list opened with, null while it is closed */
  const [openedWith, setOpenedWith] = useState<string | null>(null);
  const open = openedWith !== null;
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const commit = (key: string) => {
    if (key === latest.current) return;
    latest.current = key;
    onChange(key);
  };

  const show = () => {
    // typing that is not a time ends here as it does when the field is left: the time from before comes back
    const back = typed !== null && parseTime(typed) === null;
    if (back) commit(before.current);
    setTyped(null);
    setOpenedWith(back ? before.current : latest.current);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    // Alt+↓ and F4 open the list, as in the browser's field
    if ((e.key === "ArrowDown" && e.altKey) || e.key === "F4") {
      e.preventDefault();
      return show();
    }
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const current = (typed === null ? null : parseTime(typed)) ?? minutesOfKey(value) ?? 0;
    const next = keyOfMinutes(stepTime(current, e.shiftKey ? 60 : step, e.key === "ArrowUp" ? 1 : -1));
    setTyped(null);
    commit(next);
  };

  /** the list closed; after a key the focus goes back to the field */
  const close = (refocus: boolean) => {
    setOpenedWith(null);
    if (refocus) input.current?.focus();
  };

  return (
    <span ref={wrap} className={s.wrap}>
      <input
        {...rest}
        ref={input}
        type="text"
        data-time-field
        inputMode="text"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        className={cx(s.time, className)}
        value={typed ?? displayTime(value)}
        onChange={(e) => {
          setTyped(e.target.value);
          const minutes = parseTime(e.target.value);
          if (minutes !== null) commit(keyOfMinutes(minutes));
        }}
        onKeyDown={onKey}
        onFocus={(e) => {
          before.current = latest.current;
          onFocus?.(e);
        }}
        onBlur={(e) => {
          // "1170" typed: 01:00, 11:00 and 01:17 went to the form on the way, the time from before comes back
          if (typed !== null && parseTime(typed) === null) commit(before.current);
          setTyped(null);
          onBlur?.(e);
        }}
      />
      <button
        type="button"
        className={s.clock}
        tabIndex={-1}
        disabled={disabled}
        aria-label={t.common.chooseTime}
        aria-expanded={open}
        aria-haspopup="dialog"
        // a press does not take the focus from the field, as the browser's clock does not
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (open ? close(true) : show())}
      >
        <Clock size={14} />
      </button>
      {openedWith !== null && wrap.current && (
        <Picker
          anchor={wrap.current}
          minutes={minutesOfKey(value) ?? 0}
          initial={openedWith}
          step={step}
          onPick={(minutes) => commit(keyOfMinutes(minutes))}
          onRevert={commit}
          onClose={close}
        />
      )}
    </span>
  );
};

type PickerProps = {
  /** the field with its clock: the list stands under it */
  anchor: HTMLElement;
  minutes: number;
  /** the value when the list opened: Esc brings it back */
  initial: string;
  step: number;
  onPick: (minutes: number) => void;
  onRevert: (key: string) => void;
  onClose: (refocus: boolean) => void;
};

const GAP = 4;



/** The list under the field: a column of hours, of minutes and, in 12 hours, of AM and PM. A click or an arrow key
 *  chooses at once; Enter, Tab or a click elsewhere close it, Esc closes it with the time it opened with.
 *  It stands over the page, so a form that scrolls does not cut it */
const Picker = ({ anchor, minutes, initial, step, onPick, onRevert, onClose }: PickerProps) => {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const columns = pickerColumns(minutes, step);
  const rtl = document.documentElement.dir === "rtl";
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // under the field, or over it when there is no room below; in right-to-left the end edges line up
  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const r = anchor.getBoundingClientRect();
    const below = r.bottom + GAP + node.offsetHeight <= window.innerHeight;
    const top = below ? r.bottom + GAP : Math.max(GAP, r.top - GAP - node.offsetHeight);
    const start = rtl ? r.right - node.offsetWidth : r.left;
    setPlace({ top, left: Math.max(GAP, Math.min(start, window.innerWidth - node.offsetWidth - GAP)) });
  }, [anchor, rtl]);

  // once in place each column shows its choice, and the first column's choice takes the focus
  const placed = place !== null;
  useEffect(() => {
    const node = root.current;
    if (!node || !placed) return;
    node.querySelectorAll<HTMLElement>('[aria-selected="true"]').forEach((el) => el.scrollIntoView?.({ block: "center" }));
    node.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [placed]);

  // a press or the focus elsewhere, a scroll of the page under it or a new window size close the list,
  // as the browser's list closes once the focus leaves its field
  useEffect(() => {
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (!root.current?.contains(target) && !anchor.contains(target)) closeRef.current(false);
    };
    const resized = () => closeRef.current(false);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", resized);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", resized);
    };
  }, [anchor]);

  /** the column's name for screen readers; AM and PM as the language writes them: "午前 / 午後" */
  const partName = (col: PickerColumn): string =>
    col.id === "hour" ? t.common.hours : col.id === "minute" ? t.common.minutes : col.options.map((o) => o.label).join(" / ");

  const focusOption = (column: number, value: number) => {
    const option = root.current?.querySelectorAll('[role="listbox"]')[column]?.querySelector<HTMLElement>(`[data-value="${value}"]`);
    option?.focus({ preventScroll: true });
    option?.scrollIntoView?.({ block: "nearest" });
  };

  const choose = (column: number, value: number) => {
    onPick(withPart(minutes, columns[column].id, value));
    // the list renders again with the new choice; the focus stays on it
    focusOption(column, value);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>, column: number) => {
    const col = columns[column];
    const at = col.options.findIndex((o) => o.value === col.selected);
    const pick = (index: number) => choose(column, col.options[Math.max(0, Math.min(col.options.length - 1, index))].value);
    const side = (dir: 1 | -1) => {
      const next = column + (rtl ? -dir : dir);
      if (next >= 0 && next < columns.length) focusOption(next, columns[next].selected);
    };
    if (e.key === "Tab") return onClose(true);
    const action: Record<string, () => void> = {
      ArrowDown: () => pick(at + 1),
      ArrowUp: () => pick(at - 1),
      Home: () => pick(0),
      End: () => pick(col.options.length - 1),
      ArrowRight: () => side(1),
      ArrowLeft: () => side(-1),
      Enter: () => onClose(true),
      Escape: () => {
        onRevert(initial);
        onClose(true);
      },
    };
    if (!action[e.key]) return;
    e.preventDefault();
    // Esc and Enter belong to the list here, not to the form under it
    e.stopPropagation();
    action[e.key]();
  };

  return createPortal(
    <div
      ref={root}
      className={s.picker}
      role="dialog"
      aria-label={t.common.chooseTime}
      dir={rtl ? "rtl" : undefined}
      style={place ?? { visibility: "hidden" }}
    >
      {columns.map((col, i) => (
        <div key={col.id} role="listbox" aria-label={partName(col)} className={s.column} onKeyDown={(e) => onKey(e, i)}>
          {col.options.map((o) => {
            const selected = o.value === col.selected;
            return (
              <div
                key={o.value}
                role="option"
                data-value={o.value}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={cx(s.option, selected && s.selected)}
                onClick={() => choose(i, o.value)}
              >
                {o.label}
              </div>
            );
          })}
        </div>
      ))}
    </div>,
    document.body,
  );
};
