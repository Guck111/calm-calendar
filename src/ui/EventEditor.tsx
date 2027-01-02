// The window of an event next to it in the calendar: its card or its form.
import { useUnit } from "effector-react";
import { type CSSProperties, type MouseEvent, useEffect } from "react";
import { $calendarById, $writableCalendars } from "@/model/calendars";
import { $askScope, $draft, editCancelled, editorClosed, $editorSession, $mode, $opened, scopeCancelled } from "@/model/editor";
import { $askShare, shareCancelled } from "@/model/upload";
import { $isUntouched, coveredByWindow } from "@/model/waiting-drafts";
import { t } from "@/shared/i18n";
import { eventColor } from "@/shared/lib/colors";
import { cx } from "./Button";
import { EventForm } from "./EventForm";
import { EventDetails } from "./EventDetails";
import s from "./EventEditor.module.css";
import { onOtherWindow, useLayer } from "./layers";
import { useBeside } from "./useBeside";

export const EventEditor = () => {
  const [draft, opened, mode, writable, byId, ask, close, cancel, cancelScope, askShare, cancelShare, session, isUntouched, covered] = useUnit([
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
    $isUntouched,
    coveredByWindow,
  ]);
  // Stryker disable next-line ArrayDeclaration: the unit never changes, so any list runs the effect once
  useEffect(() => onOtherWindow(covered), [covered]);

  const viewed = mode === "view" ? opened : null;
  const { card, place } = useBeside(draft && viewed ? viewed.key : null);
  const onEscape = () => {
    // a question in the form closes first
    if (askShare) return cancelShare();
    if (ask) return cancelScope();
    // the key may be for what was there before: the focus shows what closes the form
    // Stryker disable next-line OptionalChaining: an untouched draft is on the screen, in the form with its ×
    if (isUntouched) return card.current?.querySelector<HTMLElement>("[data-close]")?.focus();
    // from editing an existing event Esc returns to the view
    if (mode === "edit" && opened) cancel();
    else close();
  };
  useLayer(card, onEscape, { open: draft !== null, content: session });
  const onBeside = (e: MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    // the focus is in the next form already, if there is one
    e.preventDefault();
    if (e.detail <= 1 && !isUntouched) close();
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
        aria-label={draft.id ? t.common.event : t.common.newEvent}
        // said when the card opens: the focus goes to a button that does not name the event
        aria-describedby={viewed ? "event-title event-when" : undefined}
        style={{ "--c": eventColor(viewed ?? draft, calendar), ...place } as CSSProperties}
      >
        {viewed ? <EventDetails event={viewed} editable={editable} /> : <EventForm key={session} />}
      </div>
    </div>
  );
};
