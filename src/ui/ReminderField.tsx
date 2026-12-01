import { useState } from "react";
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
  onChange: (value: ReminderValue) => void;
};

type Edit = { minutes: number; onChange: (minutes: number) => void };

/** "45 [minutes]": the unit stays as chosen while the number is typed */
const TimedCustom = ({ minutes, onChange, unit, onUnit }: Edit & { unit: Unit; onUnit: (unit: Unit) => void }) => {
  const { amount } = splitTimed(minutes, unit);
  return (
    <>
      <input
        type="number"
        className={s.num}
        min={0}
        value={amount}
        aria-label={t.remind.amount}
        onChange={(e) => {
          onUnit(unit);
          onChange(joinTimed(Number(e.target.value), unit));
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

/** "3 days, 07:30": the day before the event at the earliest, Google takes nothing later */
const AllDayCustom = ({ minutes, onChange }: Edit) => {
  const { days, time } = splitAllDay(minutes);
  return (
    <>
      <input
        type="number"
        className={s.num}
        min={1}
        max={28}
        value={days}
        aria-label={t.remind.daysBefore}
        onChange={(e) => onChange(joinAllDay(Number(e.target.value), time))}
      />
      <span>{unitName("day", days)}</span>
      <input type="time" value={time} aria-label={t.remind.time} onChange={(e) => onChange(joinAllDay(days, e.target.value))} />
    </>
  );
};

/** "Reminder" field: up to five times, each a usual one or a custom one */
export const ReminderField = ({ value, allDay, calendarDefaults, max, onChange }: Props) => {
  // the row opened with "Custom…" while its time is still a usual one
  const [customRow, setCustomRow] = useState<number | null>(null);
  const [units, setUnits] = useState<Record<number, Unit>>({});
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

  return (
    <div className={s.field} role="group" aria-label={t.remind.label}>
      <span>{t.remind.label}</span>
      <div className={s.reminders}>
        {rows.map((minutes, row) => {
          const custom = minutes !== null && (customRow === row || !presets.includes(minutes));
          const choice = minutes === null ? (value === "default" ? "default" : "none") : custom ? "custom" : String(minutes);
          return (
            <div key={row} className={s.reminder}>
              <select value={choice} aria-label={t.remind.label} onChange={(e) => onSelect(row, e.target.value)}>
                {rows.length === 1 && (
                  <>
                    <option value="default">{calendarLabel}</option>
                    <option value="none">{t.remind.none}</option>
                  </>
                )}
                {presets.map((m) => (
                  <option key={m} value={m}>
                    {describe(m)}
                  </option>
                ))}
                <option value="custom">{custom && !presets.includes(minutes) ? describe(minutes) : t.repeat.custom}</option>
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
      </div>
    </div>
  );
};
