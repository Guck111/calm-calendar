// The question before a sign-out that would lose what is deleted here and has not reached Google yet
import { useUnit } from "effector-react";
import { useRef } from "react";
import { $signOutQuestion, signOutCancelled, signOutConfirmed } from "@/model/deletions-send";
import { t } from "@/shared/i18n";
import { Button, cx } from "./Button";
import { useLayer } from "./layers";
import p from "./Popup.module.css";
import s from "./SignOutPrompt.module.css";

const NAMED = 3;
const inWords = (titles: string[]): string => titles.slice(0, NAMED).join(", ") + (titles.length > NAMED ? ` +${titles.length - NAMED}` : "");

const Question = ({ account, titles }: { account: string | void; titles: string[] }) => {
  const [confirm, cancel] = useUnit([signOutConfirmed, signOutCancelled]);
  const dialog = useRef<HTMLDivElement>(null);
  useLayer(dialog, cancel);
  return (
    <div role="presentation" className={p.backdrop} onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <div ref={dialog} className={cx(p.dialog, s.dialog)} role="alertdialog" aria-modal="true" aria-labelledby="sign-out-title" aria-describedby="sign-out-text">
        <h2 id="sign-out-title">{account ? t.accounts.signOutTitle(account) : t.sidebar.signOut}</h2>
        <p id="sign-out-text">{t.accounts.unsentAtSignOut(inWords(titles))}</p>
        <div className={s.actions}>
          <Button danger variant="ghost" onClick={() => confirm()}>
            {t.accounts.signOutAndLose}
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
