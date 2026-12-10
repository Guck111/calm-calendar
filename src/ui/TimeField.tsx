import { useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { displayTime, keyOfMinutes, minutesOfKey, parseTime, stepTime } from "../shared/lib/time-input";
import { cx } from "./Button";
import s from "./TimeField.module.css";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "step"> & {
  /** "HH:MM", as <input type="time"> has it */
  value: string;
  /** only a time goes here, never an empty or half-typed value */
  onChange: (value: string) => void;
  /** minutes the arrow keys move the time by; Shift moves it by an hour */
  step?: number;
};

/** A time field in the app's format, 12 or 24 hours as in the settings, which the browser's own field
 *  cannot follow. What is typed stays as typed until the field is left; each time it reads as a time,
 *  the time goes to the form, as the browser's field does while its parts are typed */
export const TimeField = ({ value, onChange, step = 1, className, onBlur, onKeyDown, ...rest }: Props) => {
  const [typed, setTyped] = useState<string | null>(null);

  const commit = (key: string) => {
    if (key !== value) onChange(key);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const current = (typed === null ? null : parseTime(typed)) ?? minutesOfKey(value) ?? 0;
    const next = keyOfMinutes(stepTime(current, e.shiftKey ? 60 : step, e.key === "ArrowUp" ? 1 : -1));
    setTyped(null);
    commit(next);
  };

  return (
    <input
      {...rest}
      type="text"
      data-time-field
      inputMode="text"
      autoComplete="off"
      spellCheck={false}
      className={cx(s.time, className)}
      value={typed ?? displayTime(value)}
      onChange={(e) => {
        setTyped(e.target.value);
        const minutes = parseTime(e.target.value);
        if (minutes !== null) commit(keyOfMinutes(minutes));
      }}
      onKeyDown={onKey}
      onBlur={(e) => {
        setTyped(null);
        onBlur?.(e);
      }}
    />
  );
};
