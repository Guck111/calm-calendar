import { forwardRef, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import { lang, t } from "../shared/i18n";
import { toAppError } from "../shared/api/bridge";
import type { EventDraft } from "../shared/api/types";
import { hasValidQuickDate, parseQuick, quickToDraft, quickWhen, type QuickCalendar } from "../shared/lib/quick";
import { cx } from "./Button";
import { Sparkle } from "./icons";
import { useStateFor } from "./useStateFor";
import s from "./QuickAdd.module.css";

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

export const QuickAdd = forwardRef<QuickAddHandle, Props>(({ calendars, onCreate, onExpand, variant = "main" }, ref) => {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useStateFor<string>(() => lang);
  /** an untouched line sent again is the same event */
  const sent = useRef<Partial<EventDraft>>(null);
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));

  const trimmed = text.trim();
  const result = trimmed ? parseQuick(trimmed, new Date(), calendars) : null;
  const fallback = calendars[0]?.id ?? "";
  const calendarName = calendars.find((c) => c.id === (result?.calendarId ?? fallback))?.name;

  const submit = async (expand: boolean) => {
    if (!result || busy) return;
    const draft = { ...quickToDraft(result, fallback), ...sent.current };
    if (expand) {
      onExpand(draft);
      sent.current = null;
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
    if (!fallback) {
      setError(t.errors.noWritableCalendar);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(draft);
      sent.current = null;
      setText("");
    } catch (e) {
      sent.current = { ...sent.current, ...toAppError(e).draft };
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
      sent.current = null;
      setText("");
      setError(null);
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
          onChange={(e) => {
            sent.current = null;
            setText(e.target.value);
            setError(null);
          }}
          onKeyDown={onKeyDown}
          placeholder={variant === "widget" ? t.quick.widgetPlaceholder : t.quick.placeholder(t.quick.example)}
          disabled={busy}
          spellCheck={false}
          aria-label={t.quick.label}
          aria-keyshortcuts={variant === "main" ? FOCUS_KEY : undefined}
        />
        {variant === "main" && <kbd className={s.cap}>{FOCUS_KEY}</kbd>}
      </label>
      {result && (
        <div aria-live="polite">
          {error ? (
            <div className={s.preview}>
              <span className={s.error}>{error}</span>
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
              <span className={s.title}>{result.title || t.common.untitledShort}</span>
              <span>{quickWhen(result)}</span>
              {calendarName && <span className={s.name}>{calendarName}</span>}
              {result.location && <span className={s.name}>{result.location}</span>}
              <span className={s.keys}>{t.quick.keys}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
});
