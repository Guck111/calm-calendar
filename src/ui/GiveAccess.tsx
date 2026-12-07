import { useUnit } from "effector-react";
import { $authError, $calendarAccessMissing, $signingIn, accessRequested } from "../model/auth";
import type { Feature } from "../shared/api/types";
import { t } from "../shared/i18n";
import { MissingCalendarAccess } from "./MissingCalendarAccess";
import { SignInActions } from "./SignInActions";
import s from "./GiveAccess.module.css";

/** The account has not given the Google permission a feature needs: says what it is for and asks for it.
 *  Google opens in the browser with this account, the new permission is one more checkbox there.
 *  Unticking the calendar boxes on that page shows here which ones to tick */
export const GiveAccess = ({ account, feature }: { account: string; feature: Feature }) => {
  const [request, signingIn, error, missing] = useUnit([accessRequested, $signingIn, $authError, $calendarAccessMissing]);
  return (
    <div className={s.box} data-feature={feature}>
      <p className={s.text}>{t.access[feature]}</p>
      {missing?.account === account && missing.feature === feature ? (
        <MissingCalendarAccess />
      ) : (
        <button type="button" className={s.give} onClick={() => request({ account, feature })} disabled={signingIn}>
          {signingIn ? t.auth.finishInBrowser : t.access.give}
        </button>
      )}
      {signingIn && <SignInActions />}
      {!missing && error && <p className={s.error}>{error}</p>}
    </div>
  );
};
