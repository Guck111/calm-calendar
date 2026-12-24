import { useUnit } from "effector-react";
import { useEffect, useRef } from "react";
import { $authError, $calendarAccessMissing, $signingIn, accessRequested, giveAccessHidden, giveAccessShown } from "@/model/auth";
import type { Feature } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { MissingCalendarAccess } from "./MissingCalendarAccess";
import { SignInActions } from "./SignInActions";
import s from "./GiveAccess.module.css";

/** The account has not given the Google permission a feature needs: says what it is for and asks for it.
 *  Google opens in the browser with this account, the new permission is one more checkbox there.
 *  Unticking the calendar boxes on that page shows here which ones to tick */
export const GiveAccess = ({ account, feature }: { account: string; feature: Feature }) => {
  const [request, signingIn, error, missing, shown, hidden] = useUnit([
    accessRequested,
    $signingIn,
    $authError,
    $calendarAccessMissing,
    giveAccessShown,
    giveAccessHidden,
  ]);
  useEffect(() => {
    shown({ account, feature });
    return () => void hidden({ account, feature });
  }, [account, feature, shown, hidden]);
  const give = useRef<HTMLButtonElement>(null);
  return (
    <div className={s.box} data-feature={feature}>
      <p className={s.text}>{t.access[feature]}</p>
      {missing?.account === account && missing.feature === feature ? (
        <MissingCalendarAccess startButton={give} />
      ) : (
        <button ref={give} type="button" className={s.give} onClick={() => request({ account, feature })} disabled={signingIn}>
          {signingIn ? t.auth.finishInBrowser : t.access.give}
        </button>
      )}
      {signingIn && <SignInActions block={{ account, feature }} startButton={give} />}
      {!missing && error && <p className={s.error} role="alert">{error}</p>}
    </div>
  );
};
