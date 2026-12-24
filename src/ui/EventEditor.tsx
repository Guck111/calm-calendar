// The window of an event next to it in the calendar: its card or its form.
import { useUnit } from "effector-react";
import { type CSSProperties, useEffect } from "react";
import { $calendarById, $writableCalendars } from "@/model/calendars";
import { $askScope, $draft, editCancelled, editorClosed, $mode, $opened, scopeCancelled } from "@/model/editor";
import { $askShare, shareCancelled } from "@/model/upload";
import { t } from "@/shared/i18n";
import { eventColor } from "@/shared/lib/colors";
import { cx } from "./Button";
import { EventForm } from "./EventForm";
import { EventDetails } from "./EventDetails";
import s from "./EventEditor.module.css";
import { useBeside } from "./useBeside";

export const EventEditor = () => {
  const [draft, opened, mode, writable, byId, ask, close, cancel, cancelScope, askShare, cancelShare] = useUnit([
    $draft,
    $opened,
    $mode,
    $writableCalendars,
    $calendarById,
    $askScope,
    editorClosed,
    editCancelled,
    scopeCancelled,
    $askShare,
    shareCancelled,
  ]);

  // the listener depends on whether the form is open, not on the draft: typing doesn't re-subscribe it
  const open = Boolean(draft);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // a question in the form closes first
      if (askShare) return cancelShare();
      if (ask) return cancelScope();
      // from editing an existing event Esc returns to the view
      if (mode === "edit" && opened) cancel();
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, mode, opened, ask, askShare, close, cancel, cancelScope, cancelShare]);

  const viewed = mode === "view" ? opened : null;
  const { card, place } = useBeside(draft && viewed ? viewed.key : null);

  if (!draft) return null;

  const calendar = byId.get(draft.calendarId);
  const editable = !opened || writable.some((c) => c.id === opened.calendarId);

  return (
    <div className={cx(s.backdrop, place !== null && s.clear)} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={card}
        className={cx(s.dialog, place !== null && s.beside)}
        role="dialog"
        aria-modal="true"
        data-event-card
        aria-label={draft.id ? t.common.event : t.common.newEvent}
        // said when the card opens: the focus goes to a button that does not name the event
        aria-describedby={viewed ? "event-title event-when" : undefined}
        style={{ "--c": eventColor(viewed ?? draft, calendar), ...place } as CSSProperties}
      >
        {viewed ? <EventDetails event={viewed} editable={editable} /> : <EventForm />}
      </div>
    </div>
  );
};
