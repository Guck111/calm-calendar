// The window of an event next to it in the calendar: its card or its form.
import { useUnit } from "effector-react";
import type { CSSProperties, MouseEvent } from "react";
import { $calendarById, $writableCalendars } from "@/model/calendars";
import { $askScope, $draft, editCancelled, editorClosed, $editorSession, $mode, $opened, scopeCancelled } from "@/model/editor";
import { $askShare, shareCancelled } from "@/model/upload";
import { $unasked } from "@/model/waiting-drafts";
import { t } from "@/shared/i18n";
import { eventColor } from "@/shared/lib/colors";
import { cx } from "./Button";
import { EventForm } from "./EventForm";
import { EventDetails } from "./EventDetails";
import s from "./EventEditor.module.css";
import { firstClick } from "./firstClick";
import { useLayer } from "./layers";
import { useBeside } from "./useBeside";

export const EventEditor = () => {
  const [draft, opened, mode, writable, byId, ask, close, cancel, cancelScope, askShare, cancelShare, session, unasked] = useUnit([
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
    $editorSession,
    $unasked,
  ]);

  const viewed = mode === "view" ? opened : null;
  const { card, place } = useBeside(draft && viewed ? viewed.key : null);
  const onEscape = () => {
    // a question in the form closes first
    if (askShare) return cancelShare();
    if (ask) return cancelScope();
    // from editing an existing event Esc returns to the view
    if (mode === "edit" && opened) cancel();
    else close();
  };
  useLayer(card, onEscape, { open: draft !== null, content: session });
  const onBeside = (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    // the focus is in the next form already, if there is one
    e.preventDefault();
    firstClick(close)(e);
  };

  if (!draft) return null;

  const calendar = byId.get(draft.calendarId);
  const editable = !opened || writable.some((c) => c.id === opened.calendarId);

  return (
    <div className={cx(s.backdrop, place !== null && s.clear)} onMouseDown={onBeside}>
      <div
        ref={card}
        className={cx(s.dialog, place !== null && s.beside)}
        role="dialog"
        aria-modal="true"
        data-event-card
        data-unasked={draft === unasked || undefined}
        aria-label={draft.id ? t.common.event : t.common.newEvent}
        // said when the card opens: the focus goes to a button that does not name the event
        aria-describedby={viewed ? "event-title event-when" : undefined}
        style={{ "--c": eventColor(viewed ?? draft, calendar), ...place } as CSSProperties}
      >
        {viewed ? <EventDetails event={viewed} editable={editable} /> : <EventForm key={session} takesFocus={draft !== unasked} />}
      </div>
    </div>
  );
};
