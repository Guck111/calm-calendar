import { useUnit } from "effector-react";
import { useEffect, useState } from "react";
import { copySignInLinkFx, signInCancelClicked, signInReopenClicked } from "../model/auth";
import { t } from "../shared/i18n";
import s from "./SignInActions.module.css";

/** While waiting for the browser with sign-in: the tab could have got lost or the person changed their mind — without a way out they'd wait 5 minutes */
export const SignInActions = ({ center = false }: { center?: boolean }) => {
  const [reopen, copy, cancel] = useUnit([signInReopenClicked, copySignInLinkFx, signInCancelClicked]);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const shown = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(shown);
  }, [copied]);
  return (
    <>
      <div className={center ? `${s.row} ${s.center}` : s.row}>
        <button type="button" className={s.link} onClick={() => reopen()}>
          {t.auth.reopen}
        </button>
        <button type="button" className={s.link} onClick={() => void copy().then(setCopied, () => setCopied(false))}>
          {copied ? t.auth.linkCopied : t.auth.copyLink}
        </button>
        <button type="button" className={s.link} onClick={() => cancel()}>
          {t.common.cancel}
        </button>
      </div>
      <p className={center ? `${s.hint} ${s.center}` : s.hint}>{t.auth.pasteHint}</p>
    </>
  );
};
