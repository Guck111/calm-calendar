// The question before a sign-out that would lose what is deleted here and has not reached Google yet
import { useUnit } from "effector-react";
import { useRef } from "react";
import { $signOutQuestion, type SignOutQuestion, signOutCancelled, signOutConfirmed } from "@/model/deletions-send";
import { t } from "@/shared/i18n";
import { namesOf } from "@/shared/lib/title";
import { Button, cx } from "./Button";
import { useLayer } from "./layers";
import p from "./Popup.module.css";
import s from "./SignOutPrompt.module.css";

const Question = ({ account, titles, ended }: SignOutQuestion) => {
  const [confirm, cancel] = useUnit([signOutConfirmed, signOutCancelled]);
  const dialog = useRef<HTMLDivElement>(null);
  useLayer(dialog, cancel);
  return (
    <div role="presentation" className={p.backdrop} onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <div ref={dialog} className={cx(p.dialog, s.dialog)} role="alertdialog" aria-modal="true" aria-labelledby="sign-out-title" aria-describedby="sign-out-text">
        <h2 id="sign-out-title">{account ? t.accounts.signOutTitle(account) : t.sidebar.signOut}</h2>
        <div id="sign-out-text" className={s.text}>
          {titles.length > 0 && <p>{t.accounts.unsentAtSignOut(namesOf(titles))}</p>}
          {ended.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
        <div className={s.actions}>
          <Button danger variant="ghost" onClick={() => confirm()}>
            {titles.length > 0 ? t.accounts.signOutAndLose : t.sidebar.signOut}
          </Button>
          <Button variant="primary" onClick={() => cancel()} autoFocus>
            {t.accounts.staySignedIn}
          </Button>
        </div>
      </div>
    </div>
  );
};

export const SignOutPrompt = () => {
  const question = useUnit($signOutQuestion);
  return question && <Question {...question} />;
};
