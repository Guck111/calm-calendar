import { useUnit } from "effector-react";
import { useEffect, useId, useRef } from "react";
import { calendarAccessRetryClicked } from "../model/auth";
import { t } from "../shared/i18n";
import { Button } from "./Button";
import { CalendarDays, Check } from "./icons";
import s from "./MissingCalendarAccess.module.css";

/** Google sign-in came back without the calendar permissions: shows which boxes to tick and signs in again.
 *  Scrolls into view: in the side panel it may appear below the window edge. The picture is a scheme, not Google's page: it holds no text and survives Google's redesigns */
export const MissingCalendarAccess = () => {
  const retry = useUnit(calendarAccessRetryClicked);
  const title = useId();
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    void box.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <section ref={box} className={s.box} aria-labelledby={title}>
      <h2 id={title} className={s.title}>
        {t.calendarAccess.title}
      </h2>
      <p className={s.text}>{t.calendarAccess.text}</p>
      <div className={s.scheme} aria-hidden>
        {["wide", "short"].map((line) => (
          <div key={line} className={s.row}>
            <CalendarDays size={14} />
            <span className={`${s.line} ${s[line]}`} />
            <span className={s.tick}>
              <Check size={10} />
            </span>
          </div>
        ))}
      </div>
      <Button variant="primary" onClick={() => retry()}>
        {t.calendarAccess.retry}
      </Button>
    </section>
  );
};
