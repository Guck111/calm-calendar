import { useUnit } from "effector-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { locale, t } from "@/shared/i18n";
import { $events, $loadError, $loading } from "@/model/events";
import { freeSlotsRequested } from "@/model/free";
import { $cursor, $now, $view, nextClicked } from "@/model/view";
import { formatWeekdayDayMonth, toTimeKey, viewDays } from "@/shared/lib/date";
import {
  FREE_KEY as KEY,
  FREE_LENGTHS as LENGTHS,
  formatFreeSlots,
  freeIntro,
  freeSlots,
  freeTimes,
  readFreeOptions as readOptions,
  type FreeOptions,
} from "@/shared/lib/free";
import { writeJson } from "@/shared/lib/storage";
import { copyText } from "@/shared/lib/clipboard";
import { Button, cx } from "./Button";
import { Clock, Close } from "./icons";
import { TimeField } from "./TimeField";
import { Told } from "./Told";
import { inFieldPopup } from "./useFieldPopup";
import s from "./Settings.module.css";
import p from "./Popup.module.css";
import c from "./Check.module.css";
import f from "./FreeSlots.module.css";
import { useUnder } from "./useBeside";


/** «09:30» → 570 */
const minutesOf = (key: string): number => {
  const [h, m] = key.split(":").map(Number);
  return h * 60 + m;
};
const timeKeyOf = (minutes: number): string => toTimeKey(new Date(2000, 0, 1, 0, minutes));

/** the lines about nothing found are a status of their own */
const toldOf = (copied: boolean, days: number): string => {
  if (copied) return t.free.copied;
  return days > 0 ? t.search.found(days) : "";
};

const FreeSlotsDialog = ({ onClose, button }: { onClose: () => void; button: RefObject<HTMLButtonElement | null> }) => {
  const { popup, place } = useUnder(button);
  const [events, view, cursor, now, next, loading] = useUnit([$events, $view, $cursor, $now, nextClicked, $loading]);
  const loadError = useUnit($loadError);
  const [options, setOptions] = useState(readOptions);
  const [copied, setCopied] = useState(false);
  const [fromUnread, setFromUnread] = useState<boolean>();
  const [toUnread, setToUnread] = useState<boolean>();
  const wrongHours = fromUnread || toUnread || options.from >= options.to;
  const hoursBeforeTyping = useRef({ from: options.from, to: options.to });
  const change = (patch: Partial<FreeOptions>) => {
    const next = { ...options, ...patch };
    setOptions(next);
    writeJson(KEY, next.from < next.to ? next : { ...next, ...hoursBeforeTyping.current });
    setCopied(false);
  };
  const found = freeSlots(events, viewDays(view, cursor), options, now);
  const text = formatFreeSlots(found, now);
  const nothing = !found.length;
  // while events for new dates are loading or failed to load, we can't compute from the old ones:
  // the week would look free
  const waiting = loading || Boolean(loadError);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className={cx(p.backdrop, !!place && p.clear)}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={popup}
        className={cx(p.dialog, !!place && p.beside)}
        style={place ?? undefined}
        role="dialog"
        aria-modal="true"
        aria-label={t.free.title}
      >
        <div className={p.head}>
          <h2>{t.free.title}</h2>
          <Button variant="ghost" icon onClick={onClose} aria-label={t.common.close}>
            <Close />
          </Button>
        </div>
        <p className={p.hint}>{t.free.hint}</p>
        <div className={f.row}>
          <label className={f.field}>
            <span>{t.free.hours}</span>
            <span
              role="group"
              aria-label={t.free.hours}
              className={f.range}
              onFocus={(e) => {
                if (!wrongHours && !inFieldPopup(e.target)) hoursBeforeTyping.current = { from: options.from, to: options.to };
              }}
            >
              <TimeField
                className={s.select}
                aria-label={t.editor.startTime}
                value={timeKeyOf(options.from)}
                onChange={(from) => change({ from: minutesOf(from) })}
                onInvalidChange={setFromUnread}
              />
              –
              <TimeField
                className={s.select}
                aria-label={t.editor.endTime}
                value={timeKeyOf(options.to)}
                onChange={(to) => change({ to: minutesOf(to) })}
                onInvalidChange={setToUnread}
              />
            </span>
          </label>
          <label className={f.field}>
            <span>{t.free.minLength}</span>
            <select
              className={s.select}
              value={options.minLength}
              onChange={(e) => change({ minLength: Number(e.target.value) })}
            >
              {LENGTHS.map((m) => (
                <option key={m} value={m}>
                  {t.free.minutes(new Intl.NumberFormat(locale).format(m))}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className={f.check}>
          <input type="checkbox" className={c.box} checked={options.weekends} onChange={(e) => change({ weekends: e.target.checked })} />
          {t.free.weekends}
        </label>
        {/* empty is not a dead end: why, and where to go next */}
        {wrongHours ? (
          <p className={f.empty} role="status">
            {t.errors.checkDateTime}
          </p>
        ) : waiting ? (
          <p className={f.empty} role="status">
            {loading ? t.common.loading : loadError}
          </p>
        ) : nothing ? (
          <p className={f.empty} role="status">
            <b>{t.free.none}</b> {t.free.noneReason}
          </p>
        ) : (
          <div className={f.found}>
            <p className={f.intro}>{freeIntro(now)}</p>
            <ul className={f.days} aria-label={t.free.title}>
              {found.map(({ day, slots }) => (
                <li key={day.getTime()} className={f.day}>
                  {formatWeekdayDayMonth(day)}: <span className={f.times}>{freeTimes(slots)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Told text={toldOf(copied, waiting || wrongHours ? 0 : found.length)} />
        <div className={f.actions}>
          {nothing && !waiting && !wrongHours && <Button onClick={() => next()}>{t.free.showLater}</Button>}
          <Button variant="primary" disabled={nothing || waiting || wrongHours} onClick={() => void copyText(text).then(setCopied)}>
            {copied ? t.free.copied : t.free.copy}
          </Button>
        </div>
      </div>
    </div>
  );
};

export const FreeSlotsButton = () => {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Ctrl+K → "Free time"
  useEffect(() => freeSlotsRequested.watch(() => setOpen(true)), []);
  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        icon
        onClick={() => setOpen(true)}
        title={t.toolbar.freeSlots}
        aria-label={t.toolbar.freeSlots}
      >
        <Clock />
      </Button>
      {open && <FreeSlotsDialog onClose={() => setOpen(false)} button={button} />}
    </>
  );
};
