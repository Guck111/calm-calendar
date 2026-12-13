import { useId, useState } from "react";
import { t } from "../shared/i18n";
import {
  UNITS,
  describeReminder,
  joinAllDay,
  joinTimed,
  nextReminder,
  presetsFor,
  splitAllDay,
  splitTimed,
  unitName,
  type Unit,
} from "../shared/lib/reminder-options";
import { Close } from "./icons";
import { TimeField } from "./TimeField";
import s from "./EventEditor.module.css";

/** popup reminders, minutes before the start; "default" — as set on the calendar */
export type ReminderValue = number[] | "default";

type Props = {
  value: ReminderValue;
  allDay: boolean;
  /** the calendar's popup reminders, named in "As in the calendar (…)" */
  calendarDefaults: number[];
  /** how many reminders the event may have */
  max: number;
  /** the event's email reminders set in Google: the calendar's reminders replace them */
  emailCount: number;
  /** the event is already in Google: its reminders on the day itself, set on the Google website, never reach the app */
  saved: boolean;
  onChange: (value: ReminderValue) => void;
};

type Edit = { minutes: number; onChange: (minutes: number) => void };

type NumberProps = { value: number; min: number; max?: number; label: string; onChange: (value: number) => void };

/** A number that can be cleared and typed again: the field keeps what was typed until it is left,
 *  and only a number goes to the form */
const NumberField = ({ value, min, max, label, onChange }: NumberProps) => {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      type="number"
      className={s.num}
      min={min}
      max={max}
      value={typed ?? value}
      aria-label={label}
      onChange={(e) => {
        setTyped(e.target.value);
        if (e.target.value.trim()) onChange(Number(e.target.value));
      }}
      onBlur={() => setTyped(null)}
    />
  );
};

/** "45 [minutes]": the unit stays as chosen while the number is typed */
const TimedCustom = ({ minutes, onChange, unit, onUnit }: Edit & { unit: Unit; onUnit: (unit: Unit) => void }) => {
  const { amount } = splitTimed(minutes, unit);
  return (
    <>
      <NumberField
        value={amount}
        min={0}
        label={t.remind.amount}
        onChange={(typed) => {
          onUnit(unit);
          onChange(joinTimed(typed, unit));
        }}
      />
      <select
        value={unit}
        aria-label={t.remind.unit}
        onChange={(e) => {
          const next = e.target.value as Unit;
          onUnit(next);
          onChange(joinTimed(amount, next));
        }}
      >
        {UNITS.map((u) => (
          <option key={u} value={u}>
            {unitName(u, amount)}
          </option>
        ))}
      </select>
    </>
  );
};

/** "3 days, 07:30": the day before the event at the earliest, Google takes nothing later.
 *  A reminder on the day itself, set on the Google website, shows zero days: the browser must not
 *  refuse to save the form because of a number the form did not ask for */
const AllDayCustom = ({ minutes, onChange }: Edit) => {
  const { days, time } = splitAllDay(minutes);
  return (
    <>
      <NumberField
        value={days}
        min={Math.min(days, 1)}
        max={28}
        label={t.remind.daysBefore}
        onChange={(typed) => onChange(joinAllDay(typed, time))}
      />
      <span>{unitName("day", days)}</span>
      <TimeField value={time} aria-label={t.remind.time} onChange={(typed) => onChange(joinAllDay(days, typed))} />
    </>
  );
};

/** "Reminder" field: up to five times, each a usual one or a custom one */
export const ReminderField = ({ value, allDay, calendarDefaults, max, emailCount, saved, onChange }: Props) => {
  // the row opened with "Custom…" while its time is still a usual one
  const [customRow, setCustomRow] = useState<number | null>(null);
  const [units, setUnits] = useState<Record<number, Unit>>({});
  // rows are told apart by their place: after a removal the rows below must not inherit what was typed above
  const [removals, setRemovals] = useState(0);
  const presets = presetsFor(allDay);
  const list = value === "default" ? [] : value;
  const describe = (minutes: number) => describeReminder(minutes, allDay);
  const calendarLabel =
    !allDay && calendarDefaults.length
      ? `${t.remind.calendarDefault} (${calendarDefaults.map(describe).join(", ")})`
      : t.remind.calendarDefault;

  const setAt = (row: number, minutes: number) => onChange(list.length ? list.map((m, i) => (i === row ? minutes : m)) : [minutes]);
  /** a custom row stays open while its fields are used, even when the time typed is a usual one */
  const edit = (row: number, minutes: number) => {
    setCustomRow(row);
    setAt(row, minutes);
  };
  const forget = () => {
    setCustomRow(null);
    setUnits({});
  };

  const onSelect = (row: number, choice: string) => {
    if (choice === "custom") {
      setCustomRow(row);
      if (!list.length) onChange([nextReminder([], allDay)]);
      return;
    }
    forget();
    if (choice === "default") onChange("default");
    else if (choice === "none") onChange([]);
    else setAt(row, Number(choice));
  };

  const rows: (number | null)[] = list.length ? list : [null];
  // the event's email reminders may already fill Google's five
  const room = max > 0 || list.length > 0;
  const hintId = useId();
  const hint =
    value === "default" && emailCount > 0
      ? t.remind.emailsRemoved
      : allDay && saved && value !== "default" && !value.length
        ? t.remind.sameDayHidden
        : null;

  return (
    <div className={s.field} role="group" aria-label={t.remind.label} aria-describedby={hint ? hintId : undefined}>
      <span>{t.remind.label}</span>
      <div className={s.reminders}>
        {rows.map((minutes, row) => {
          const custom = minutes !== null && (customRow === row || !presets.includes(minutes));
          const choice = minutes === null ? (value === "default" ? "default" : "none") : custom ? "custom" : String(minutes);
          return (
            <div key={`${removals}:${row}`} className={s.reminder}>
              <select value={choice} aria-label={t.remind.label} onChange={(e) => onSelect(row, e.target.value)}>
                {rows.length === 1 && (
                  <>
                    <option value="default">{calendarLabel}</option>
                    <option value="none">{t.remind.none}</option>
                  </>
                )}
                {room &&
                  presets.map((m) => (
                    <option key={m} value={m}>
                      {describe(m)}
                    </option>
                  ))}
                {room && <option value="custom">{custom && !presets.includes(minutes) ? describe(minutes) : t.repeat.custom}</option>}
              </select>
              {custom &&
                (allDay ? (
                  <AllDayCustom minutes={minutes} onChange={(m) => edit(row, m)} />
                ) : (
                  <TimedCustom
                    minutes={minutes}
                    onChange={(m) => edit(row, m)}
                    unit={splitTimed(minutes, units[row]).unit}
                    onUnit={(unit) => setUnits({ ...units, [row]: unit })}
                  />
                ))}
              {rows.length > 1 && (
                <button
                  type="button"
                  className={s.removeGuest}
                  aria-label={t.remind.remove}
                  title={t.remind.remove}
                  onClick={() => {
                    forget();
                    setRemovals(removals + 1);
                    onChange(list.filter((_, i) => i !== row));
                  }}
                >
                  <Close size={12} />
                </button>
              )}
            </div>
          );
        })}
        {list.length > 0 && list.length < max && (
          <button type="button" className={s.upload} onClick={() => onChange([...list, nextReminder(list, allDay)])}>
            {t.remind.add}
          </button>
        )}
        {hint && (
          <small id={hintId} className={s.hintText}>
            {hint}
          </small>
        )}
      </div>
    </div>
  );
};
