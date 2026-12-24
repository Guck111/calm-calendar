import { useEffect, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { locale, localeVersion, t, uses12h } from "@/shared/i18n";
import {
  displayTime,
  keyOfMinutes,
  minutesOfKey,
  parseTime,
  pickerColumns,
  stepTime,
  withPart,
  type PickerColumn,
} from "@/shared/lib/time-input";
import { cx } from "./Button";
import { Clock } from "./icons";
import { FIELD_POPUP, popupHost, useFieldPopup } from "./useFieldPopup";
import s from "./TimeField.module.css";
import { useStateFor } from "./useStateFor";
import f from "./FieldPopup.module.css";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "step"> & {
  /** "HH:MM", as <input type="time"> has it */
  value: string;
  /** only a time goes here, never an empty or half-typed value */
  onChange: (value: string) => void;
  /** minutes the arrow keys and the list's minutes move by; Shift moves the time by an hour */
  step?: number;
  onInvalidChange?: (invalid: boolean) => void;
};

/** A time field in the app's format, 12 or 24 hours as in the settings, which the browser's own field
 *  cannot follow. Like the browser's field it has a clock that opens a list of hours and minutes.
 *  What is typed stays as typed until the field is left; each time it reads as a time, the time goes to
 *  the form, as the browser's field does while its parts are typed. Any other text stays in the field, the form
 *  keeps the time from before the typing and cannot be saved */
export const TimeField = ({ value, onChange, step = 1, onInvalidChange, className, onBlur, onKeyDown, disabled, ...rest }: Props) => {
  const [typed, setTyped] = useStateFor<string>(() => `${locale} ${uses12h()}`);
  /** the time from before the typing */
  const before = useRef(value);
  /** the last time given to the form: the props may not have caught up yet when the focus comes back from the list */
  const latest = useRef(value);
  latest.current = value;
  const given = useRef(value);
  /** the value the list opened with, null while it is closed */
  const [openedWith, setOpenedWith] = useState<string | null>(null);
  const open = openedWith !== null;
  const wrap = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const invalid = typed !== null && parseTime(typed) === null;

  useLayoutEffect(() => {
    (input.current as HTMLInputElement).setCustomValidity(invalid ? t.errors.checkDateTime : "");
    onInvalidChange?.(invalid);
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

  const show = () => {
    setTyped(null);
    setOpenedWith(latest.current);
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
    const direction = e.key === "ArrowUp" ? 1 : -1;
    const next = keyOfMinutes(e.shiftKey ? current + direction * 60 : stepTime(current, step, direction));
    setTyped(null);
    commit(next);
  };

  /** the list closed; after a key the focus goes back to the field */
  const close = (refocus: boolean) => {
    setOpenedWith(null);
    // without a scroll: a scroll of the page may be what closed it
    // Stryker disable next-line OptionalChaining: what calls it is only there next to the mounted field
    if (refocus) input.current?.focus({ preventScroll: true });
  };

  return (
    <span ref={wrap} className={f.wrap}>
      <input
        {...rest}
        ref={input}
        type="text"
        data-time-field
        inputMode="text"
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        className={cx(f.field, s.time, className)}
        value={typed ?? displayTime(value)}
        aria-invalid={invalid || undefined}
        // the button beside it is for the mouse
        aria-keyshortcuts="Alt+ArrowDown"
        onChange={(e) => {
          if (typed === null) before.current = latest.current;
          setTyped(e.target.value);
          const minutes = parseTime(e.target.value);
          commit(minutes === null ? before.current : keyOfMinutes(minutes));
        }}
        onKeyDown={onKey}
        onBlur={(e) => {
          if (!invalid) setTyped(null);
          onBlur?.(e);
        }}
      />
      <button
        type="button"
        className={f.trigger}
        tabIndex={-1}
        disabled={disabled}
        aria-label={t.common.chooseTime}
        aria-expanded={open}
        aria-haspopup="listbox"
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

/** The list under the field: a column of hours, of minutes and, in 12 hours, of AM and PM. A click or an arrow key
 *  chooses at once; Enter, Tab or a click elsewhere close it, Esc closes it with the time it opened with.
 *  It stands over the page, so a form that scrolls does not cut it */
const Picker = ({ anchor, minutes, initial, step, onPick, onRevert, onClose }: PickerProps) => {
  const { root, rtl, placed, style } = useFieldPopup(anchor, onClose);
  const columns = pickerColumns(minutes, step);

  // once in place, and when another format changes the columns, each column shows its choice; the focus goes to the
  // choice of the column that has it, at first to the first column's
  useEffect(() => {
    const node = root.current;
    if (!node || !placed) return;
    node.querySelectorAll<HTMLElement>('[aria-selected="true"]').forEach((el) => el.scrollIntoView?.({ block: "center" }));
    const column = [...node.children].find((c) => c.contains(document.activeElement)) ?? node;
    // Stryker disable next-line OptionalChaining: the time's own hour is always in the list
    column.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [placed, root, localeVersion]);

  /** the column's name for screen readers; AM and PM as the language writes them: "午前 / 午後" */
  const partName = (col: PickerColumn): string =>
    col.id === "hour" ? t.common.hours : col.id === "minute" ? t.common.minutes : col.options.map((o) => o.label).join(" / ");

  const focusOption = (column: number, value: number) => {
    const list = (root.current as HTMLDivElement).querySelectorAll('[role="listbox"]')[column];
    const option = list.querySelector(`[data-value="${value}"]`) as HTMLElement;
    option.focus({ preventScroll: true });
    option.scrollIntoView?.({ block: "nearest" });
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
      End: () => pick(Infinity),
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
      // Stryker disable next-line StringLiteral: the mark is looked up by its name, whatever its value
      {...{ [FIELD_POPUP]: "" }}
      className={cx(f.popup, s.picker)}
      // a press on its gaps, headings or disabled parts keeps the focus where it is, so the keys keep working
      onMouseDown={(e) => e.preventDefault()}
      role="application"
      aria-label={t.common.chooseTime}
      dir={rtl ? "rtl" : undefined}
      style={style}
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
    popupHost(anchor),
  );
};
