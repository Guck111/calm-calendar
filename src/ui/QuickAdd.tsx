import { useUnit } from "effector-react";
import { forwardRef, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import { $quickError, $quickLine, $quickSaving, quickFailed, quickMayBeAdded, quickSaving, quickTyped, sentBefore } from "@/model/quick-line";
import { t } from "@/shared/i18n";
import { toAppError } from "@/shared/api/bridge";
import type { EventDraft } from "@/shared/api/types";
import { hasValidQuickDate, isCountedFromNow, parseQuick, quickToDraft, quickWhen, type QuickCalendar } from "@/shared/lib/quick";
import { cx } from "./Button";
import { Sparkle } from "./icons";
import s from "./QuickAdd.module.css";
import { Told } from "./Told";

type Props = {
  /** writable calendars; the first is the default */
  calendars: QuickCalendar[];
  onCreate: (draft: EventDraft) => Promise<void>;
  /** Ctrl+Enter: open the full form with filled fields */
  onExpand: (draft: EventDraft) => void;
  /** popup — the quick add window opened by hotkey: a larger input */
  variant?: "main" | "widget" | "popup";
};

export type QuickAddHandle = { focus: () => void };

const FOCUS_KEY = "N";

const placeholders = {
  main: () => t.quick.sidePlaceholder(t.quick.sideExample),
  widget: () => t.quick.widgetPlaceholder,
  popup: () => t.quick.placeholder(t.quick.example),
};

export const QuickAdd = forwardRef<QuickAddHandle, Props>(({ calendars, onCreate, onExpand, variant = "main" }, ref) => {
  const [line, busy, error] = useUnit([$quickLine, $quickSaving, $quickError]);
  const [setText, mayBeAdded, setBusy, setError] = useUnit([quickTyped, quickMayBeAdded, quickSaving, quickFailed]);
  const input = useRef<HTMLInputElement>(null);
  const [added, setAdded] = useState("");
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));

  const { text } = line;
  const trimmed = text.trim();
  const sent = sentBefore(line);
  const shown = sent?.read ?? (trimmed ? parseQuick(trimmed, new Date(), calendars) : null);
  const fallback = calendars[0]?.id ?? "";
  // the calendars came since: there is one now
  const reason = fallback && error === t.errors.noWritableCalendar ? null : error;
  const calendarName = calendars.find((c) => c.id === (shown?.calendarId ?? fallback))?.name;

  const submit = async (expand: boolean) => {
    if (!shown || busy) return;
    const now = new Date();
    // "in 30 min" is from this Enter; any other line is added at the time the hint has shown
    const result = !sent && isCountedFromNow(trimmed, now, calendars) ? parseQuick(trimmed, now, calendars) : shown;
    // the form too: with no list yet, a calendar named in the line would be lost
    if (!fallback) {
      setError(t.errors.noWritableCalendar);
      return;
    }
    const draft = { ...sent?.draft, ...quickToDraft(result, fallback) };
    if (expand) {
      onExpand(draft);
      setText("");
      return;
    }
    if (!hasValidQuickDate(result)) {
      setError(t.errors.checkDateTime);
      return;
    }
    if (!result.title) {
      setError(t.errors.titleRequired);
      return;
    }
    setBusy(true);
    setError(null);
    setAdded("");
    try {
      await onCreate(draft);
      setText("");
      setAdded(t.editor.saved(draft.title));
    } catch (e) {
      const left = toAppError(e).draft;
      // it may be there: the same line stays the same event, in the same calendar and on the same day, also when "11:00" would
      // be tomorrow by now
      if (left?.creation) mayBeAdded({ draft: { ...draft, ...left }, read: { ...result, calendarId: draft.calendarId } });
      setError(e && typeof e === "object" && "message" in e ? String(e.message) : t.errors.createFailed);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void submit(e.ctrlKey || e.metaKey);
    }
    if (e.key === "Escape") {
      setText("");
      input.current?.blur();
    }
  };

  return (
    <div className={cx(s.quick, variant === "widget" && s.widget, variant === "popup" && s.popup)}>
      <label className={s.field}>
        {variant !== "widget" && <Sparkle />}
        <input
          ref={input}
          className={s.input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholders[variant]()}
          disabled={busy}
          spellCheck={false}
          aria-label={t.quick.label}
          aria-keyshortcuts={variant === "main" ? FOCUS_KEY : undefined}
        />
        {variant === "main" && <kbd className={s.cap}>{FOCUS_KEY}</kbd>}
      </label>
      <Told text={added} />
      {shown && (
        <div aria-live="polite">
          {reason ? (
            <div className={s.preview}>
              <span className={s.error}>{reason}</span>
            </div>
          ) : (
            // click on the hint is the same as Enter; focus stays in the input
            <button
              type="button"
              className={cx(s.preview, s.action)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => void submit(e.ctrlKey || e.metaKey)}
              disabled={busy}
            >
              <span className={s.title}>{shown.title || t.common.untitledShort}</span>
              <span>{quickWhen(shown)}</span>
              {calendarName && <span className={s.name}>{calendarName}</span>}
              {shown.location && <span className={s.name}>{shown.location}</span>}
              <span className={s.keys}>{t.quick.keys}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
});
