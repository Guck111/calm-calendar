import { useUnit } from "effector-react";
import { useEffect, useId, useRef } from "react";
import { $calendarAccessFocused, calendarAccessClosed, calendarAccessFocused, calendarAccessRetryClicked } from "../model/auth";
import { t } from "../shared/i18n";
import { Button } from "./Button";
import { CalendarDays, Check, Close } from "./icons";
import s from "./MissingCalendarAccess.module.css";

/** Google sign-in came back without the calendar permissions: shows which boxes to tick and signs in again.
 *  The first time after a failed sign-in it scrolls into view, as it may appear below the edge of the side panel, and
 *  takes the focus: it replaces the button the keyboard was on. The picture is a scheme, not Google's page: it holds
 *  no text and survives Google's redesigns */
export const MissingCalendarAccess = () => {
  const [retry, close, focused, wasFocused] = useUnit([
    calendarAccessRetryClicked,
    calendarAccessClosed,
    calendarAccessFocused,
    $calendarAccessFocused,
  ]);
  const title = useId();
  const box = useRef<HTMLElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  useEffect(
    () => {
      if (wasFocused) return;
      // Stryker disable next-line OptionalChaining: the effect runs after mount, when the ref is always set
      box.current?.scrollIntoView({ block: "nearest" });
      // Stryker disable next-line OptionalChaining: the effect runs after mount, when the ref is always set
      retryButton.current?.focus({ preventScroll: true });
      focused();
    },
    // Stryker disable next-line ArrayDeclaration: the screen goes away whenever wasFocused turns back to false, so the effect acts only on mount either way
    [wasFocused, focused],
  );
  return (
    <section ref={box} className={s.box} aria-labelledby={title}>
      <div className={s.head}>
        <h2 id={title} className={s.title}>
          {t.calendarAccess.title}
        </h2>
        <Button variant="ghost" icon onClick={() => close()} aria-label={t.common.close}>
          <Close size={14} />
        </Button>
      </div>
      <p className={s.text}>{t.calendarAccess.text}</p>
      <div className={s.scheme} aria-hidden>
        {[0, 1].map((row) => (
          <div key={row} className={s.row}>
            <CalendarDays size={14} />
            <span className={s.line} />
            <span className={s.tick}>
              <Check size={10} />
            </span>
          </div>
        ))}
      </div>
      <Button ref={retryButton} variant="primary" onClick={() => retry()}>
        {t.calendarAccess.retry}
      </Button>
    </section>
  );
};
