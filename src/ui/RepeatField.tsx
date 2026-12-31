import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { t } from "@/shared/i18n";
import { draftRule, seriesRule } from "@/shared/api/series/plan";
import { draftZone } from "@/shared/api/google-events";
import type { EventDraft } from "@/shared/api/types";
import { addMonths, toDateKey } from "@/shared/lib/date";
import {
  FREQS,
  PRESETS,
  buildRecurrence,
  describeRule,
  monthlyNth,
  orderedWeekdays,
  presetOf,
  presetRule,
  weekdayLabel,
  weekdayLongName,
  weekdayOf,
  withWeekStart,
  type Freq,
  type PresetId,
  type Rule,
  type RuleEnd,
  type Weekday,
} from "@/shared/lib/rrule";
import { repeatRefused } from "@/model/editor";
import { draftStart } from "@/model/event-draft";
import { cx } from "./Button";
import { DateField } from "./DateField";
import s from "./EventEditor.module.css";
import { isTyping } from "./isTyping";
import { topWindow } from "./layers";

const clamp = (value: string, max: number) => Math.min(max, Math.max(1, Math.round(Number(value)) || 1));

/** Custom rule: interval, weekdays, monthly variant and end */
type CustomProps = { rule: Rule; start: Date; locked: boolean; onChange: (r: Rule) => void; onRevert: () => void };

const CustomRule = ({ rule, start, locked, onChange, onRevert }: CustomProps) => {
  const r = t.repeat;
  const ends = useId();
  const patch = (p: Partial<Rule>) => onChange({ ...rule, ...p });
  const patchPattern = (p: Partial<Rule>) => onChange(withWeekStart({ ...rule, ...p }));
  const toggle = (d: Weekday) => {
    const days = rule.days.includes(d) ? rule.days.filter((x) => x !== d) : [...rule.days, d];
    if (days.length) patchPattern({ days });
  };
  const setFreq = (freq: Freq) => patchPattern({ freq, nth: undefined });
  const untilDate = rule.end.kind === "until" ? rule.end.date : toDateKey(addMonths(start, 3));
  const count = rule.end.kind === "count" ? rule.end.count : 10;
  // Stryker disable next-line BooleanLiteral: only a change of the key matters, not where it starts
  const [dateFieldReset, setDateFieldReset] = useState(false);
  const endOnDate = () => patch({ end: { kind: "until", date: untilDate } });
  const endWithoutDate = (end: RuleEnd) => {
    setDateFieldReset((reset) => !reset);
    patch({ end });
  };

  return (
    <fieldset className={s.custom} disabled={locked}>
      <div className={s.row}>
        <span className={s.rowLabel}>{r.interval}</span>
        <input
          type="number"
          className={s.num}
          min={1}
          max={99}
          value={rule.interval}
          onChange={(e) => patchPattern({ interval: clamp(e.target.value, 99) })}
          aria-label={r.interval}
        />
        <select value={rule.freq} onChange={(e) => setFreq(e.target.value as Freq)} aria-label={r.period}>
          {FREQS.map((f) => (
            <option key={f} value={f}>
              {r.unit(f, rule.interval)}
            </option>
          ))}
        </select>
      </div>

      {rule.freq === "WEEKLY" && (
        <div className={s.days} role="group" aria-label={r.days}>
          {orderedWeekdays().map((d) => (
            <button
              key={d}
              type="button"
              className={cx(s.day, rule.days.includes(d) && s.dayOn)}
              aria-pressed={rule.days.includes(d)}
              title={weekdayLongName(d)}
              onClick={() => toggle(d)}
            >
              {weekdayLabel(d)}
            </button>
          ))}
        </div>
      )}

      {rule.freq === "MONTHLY" && (
        <select
          value={rule.nth ? "nth" : "day"}
          onChange={(e) => patch({ nth: e.target.value === "nth" ? monthlyNth(start) : undefined })}
          aria-label={r.monthlyBy}
        >
          <option value="day">{r.onMonthDay(start.getDate())}</option>
          <option value="nth">{r.onNth(monthlyNth(start), start.getDay(), weekdayLongName(weekdayOf(start)))}</option>
        </select>
      )}

      <fieldset className={s.ends}>
        <legend>{r.ends}</legend>
        <label className={s.end}>
          <input
            type="radio"
            name={ends}
            checked={rule.end.kind === "never"}
            // Stryker disable next-line ObjectLiteral,StringLiteral: a rule is written the same for any end that is neither a date nor a number
            onChange={() => endWithoutDate({ kind: "never" })}
          />
          {r.never}
        </label>
        <label className={s.end} onInput={endOnDate}>
          <input
            type="radio"
            name={ends}
            checked={rule.end.kind === "until"}
            onChange={endOnDate}
            aria-label={r.until}
          />
          {r.until}
          <DateField
            key={String(dateFieldReset)}
            value={untilDate}
            min={toDateKey(start)}
            onChange={(date) => patch({ end: { kind: "until", date } })}
            onRevert={onRevert}
            aria-label={r.until}
          />
        </label>
        <label className={s.end}>
          <input
            type="radio"
            name={ends}
            checked={rule.end.kind === "count"}
            onChange={() => endWithoutDate({ kind: "count", count })}
            aria-label={r.count}
          />
          {r.count}
          <input
            type="number"
            className={s.num}
            min={1}
            max={999}
            value={count}
            onChange={(e) => endWithoutDate({ kind: "count", count: clamp(e.target.value, 999) })}
            aria-label={r.count}
          />
          {r.countUnit(count)}
        </label>
      </fieldset>
    </fieldset>
  );
};

type Props = {
  draft: EventDraft;
  /** the series rule is still loading */
  loading: boolean;
  /** the rule of this occurrence's series can't be changed from here */
  locked?: boolean;
  /** why the rule is locked, under the field */
  note?: string;
  onChange: (recurrence: string[]) => void;
};

/** A save asked for another repeat: the field comes into view and takes the focus, once it can be used. Not from a field
 *  being typed in, where the next letter would choose a repeat, nor from a window opened over the form */
const useAskedAgain = (field: RefObject<HTMLSelectElement | null>, loading: boolean) => {
  const [asked, setAsked] = useState(false);
  // Stryker disable next-line ArrayDeclaration: any list that never changes runs it once
  useEffect(() => repeatRefused.watch(() => setAsked(true)), []);
  useEffect(() => {
    if (!asked || loading) return;
    setAsked(false);
    const select = field.current;
    // no date, no field
    if (!select) return;
    select.labels[0].scrollIntoView({ block: "nearest" });
    if (topWindow()?.contains(select) && !isTyping(document.activeElement)) select.focus();
  }, [asked, loading, field]);
};

/** "Repeat" field: presets from the start date and a custom rule */
export const RepeatField = ({ draft, loading, locked = false, note, onChange }: Props) => {
  const [customOpen, setCustomOpen] = useState(false);
  const presets = useRef<HTMLSelectElement>(null);
  useAskedAgain(presets, loading);
  const r = t.repeat;
  if (Number.isNaN(draftStart(draft).getTime())) return null;

  const { rule, extra, start } = locked ? seriesRule(draft) : draftRule(draft);
  const zone = draftZone(draft);
  const repeating = draft.recurrence.length > 0;
  const preset = rule ? presetOf(rule, start) : null;
  const value = loading ? "loading" : !repeating ? "none" : !rule ? "special" : customOpen || !preset ? "custom" : preset;
  const set = (next: Rule | null) => onChange(buildRecurrence(next, extra, start, draft.allDay, zone));

  const onSelect = (v: string) => {
    if (v === "none") {
      setCustomOpen(false);
      set(null);
    } else if (v === "custom") {
      setCustomOpen(true);
      if (!rule) set(presetRule("weekly", start));
    } else if (v !== "special") {
      setCustomOpen(false);
      set(presetRule(v as PresetId, start));
    }
  };

  return (
    <>
      <label className={s.field}>
        <span>{r.label}</span>
        <select ref={presets} value={value} onChange={(e) => onSelect(e.target.value)} disabled={loading || locked}>
          {loading && <option value="loading">{r.loading}</option>}
          <option value="none">{r.none}</option>
          {PRESETS.map((id) => (
            <option key={id} value={id}>
              {describeRule(presetRule(id, start), start)}
            </option>
          ))}
          {value === "special" && <option value="special">{r.special}</option>}
          <option value="custom">{value === "custom" && rule ? describeRule(rule, start) : r.custom}</option>
        </select>
      </label>
      {value === "custom" && rule && (
        <CustomRule rule={rule} start={start} locked={locked} onChange={set} onRevert={() => set(rule)} />
      )}
      {note && <p className={s.note}>{note}</p>}
    </>
  );
};
