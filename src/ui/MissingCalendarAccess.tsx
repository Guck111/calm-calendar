import { useUnit } from "effector-react";
import { createContext, type RefObject, useContext, useEffect, useId, useRef } from "react";
import { $calendarAccessFocused, calendarAccessClosed, calendarAccessFocused, calendarAccessRetryClicked } from "../model/auth";
import { t } from "../shared/i18n";
import { Button } from "./Button";
import { CalendarDays, Check, Close } from "./icons";
import s from "./MissingCalendarAccess.module.css";

/** true inside the side panel while the panel is hidden */
export const PanelHidden = createContext(false);

/** Google sign-in came back without the calendar permissions: shows which boxes to tick and signs in again.
 *  The first time it is on screen after a failed sign-in it scrolls into view, as it may appear below the edge of the
 *  side panel, and takes the focus when the keyboard has lost it: it replaces the button the keyboard was on.
 *  Inside a hidden side panel (PanelHidden) it waits until the panel shows. Closed with the keyboard on it, it hands
 *  the focus to startButton, the button it replaced, which comes back. The two ticked rows quote Google's labels
 *  of the required permissions; the text above also says what they are for, in case Google rewords them */
export const MissingCalendarAccess = ({ startButton }: { startButton?: RefObject<HTMLButtonElement | null> }) => {
  const hidden = useContext(PanelHidden);
  const [retry, close, focused, wasFocused] = useUnit([
    calendarAccessRetryClicked,
    calendarAccessClosed,
    calendarAccessFocused,
    $calendarAccessFocused,
  ]);
  const title = useId();
  const box = useRef<HTMLElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (wasFocused || hidden) return;
    // Stryker disable next-line OptionalChaining: the effect runs after mount, when the ref is always set
    box.current?.scrollIntoView({ block: "nearest" });
    // Stryker disable next-line OptionalChaining: the effect runs after mount, when the ref is always set
    if ((document.activeElement ?? document.body).matches("body, :disabled")) retryButton.current?.focus({ preventScroll: true });
    focused();
  }, [wasFocused, hidden, focused]);
  useEffect(
    () => () => {
      if (document.activeElement === document.body) startButton?.current?.focus();
    },
    // Stryker disable next-line ArrayDeclaration: a ref object never changes, so any list runs the cleanup only at unmount
    [startButton],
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
      <ul className={s.scheme}>
        {[t.calendarAccess.calendarList, t.calendarAccess.events].map((label) => (
          <li key={label} className={s.row}>
            <CalendarDays size={14} />
            <span className={s.label}>{label}</span>
            <span className={s.tick}>
              <Check size={10} />
            </span>
          </li>
        ))}
      </ul>
      <Button ref={retryButton} variant="primary" onClick={() => retry()}>
        {t.calendarAccess.retry}
      </Button>
    </section>
  );
};
