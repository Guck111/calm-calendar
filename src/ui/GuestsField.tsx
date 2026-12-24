// The guests in the event form: added by email, removed with ×.
import { useUnit } from "effector-react";
import { useState } from "react";
import { $demo } from "@/model/auth";
import { hasGuests } from "@/shared/api/google-events";
import type { Attendee } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { cx } from "./Button";
import s from "./EventEditor.module.css";
import { FindTime, GuestBusy, GuestsTold } from "./FindTime";
import { Close } from "./icons";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Guests: email via Enter, comma or space; each one shows their invitation response */
export const GuestsField = ({ guests, onChange }: { guests: Attendee[]; onChange: (guests: Attendee[]) => void }) => {
  const demo = useUnit($demo);
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const add = () => {
    const emails = text.split(/[\s,;]/).filter(Boolean);
    if (!emails.length) return;
    if (!emails.every((e) => EMAIL.test(e))) return setBad(true);
    const known = new Set(guests.map((g) => g.email.toLowerCase()));
    const fresh = emails.filter((e) => !known.has(e.toLowerCase())).map((email) => ({ email }));
    onChange([...guests, ...fresh]);
    setText("");
  };
  return (
    <div className={s.field}>
      <span>{t.editor.guests}</span>
      {guests.length > 0 && (
        <ul className={cx(s.guests, s.chips)}>
          {guests.map((g) => (
            <li key={g.email} className={s.guest}>
              <span className={s.guestName} title={g.email}>
                {g.displayName || g.email}
              </span>
              {g.organizer ? (
                <small>{t.editor.organizer}</small>
              ) : (
                g.responseStatus && <small>{t.editor.guestStatus[g.responseStatus]}</small>
              )}
              {!g.self && <GuestBusy email={g.email} />}
              {!g.organizer && !g.self && (
                <button
                  type="button"
                  className={s.removeGuest}
                  onClick={() => onChange(guests.filter((x) => x !== g))}
                  aria-label={t.editor.removeGuest(g.email)}
                  title={t.editor.removeGuest(g.email)}
                >
                  <Close size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {/* not last: the look of the last one in a field is the look of its input */}
      <GuestsTold />
      <input
        type="email"
        multiple
        value={text}
        placeholder={t.editor.addGuest}
        aria-label={t.editor.addGuest}
        aria-invalid={bad}
        onChange={(e) => {
          setText(e.target.value);
          setBad(false);
        }}
        onKeyDown={(e) => {
          // Enter with text in the field adds a guest instead of saving the form
          if ((e.key === "Enter" || e.key === ",") && text.trim()) {
            e.preventDefault();
            add();
          }
        }}
        onBlur={() => add()}
      />
      {bad && <small className={s.error} role="alert">{t.editor.badEmail}</small>}
      {hasGuests(guests) && !demo && <small className={s.hintText}>{t.editor.invitesNote}</small>}
      <FindTime />
    </div>
  );
};
