import { useUnit } from "effector-react";
import { t } from "@/shared/i18n";
import { useEffect, useRef, useState, type SubmitEvent } from "react";
import {
  $authError,
  $calendarAccessMissing,
  $needsClient,
  $signingIn,
  $status,
  $statusError,
  clientEditCancelled,
  clientEditRequested,
  clientSubmitted,
  saveClientFx,
  signInClicked,
} from "@/model/auth";
import { $statsNoticeOpen } from "@/model/stats-notice";
import { readSettings } from "@/shared/lib/glass";
import { setUsageStats } from "@/shared/telemetry";
import { Button } from "./Button";
import { MissingCalendarAccess } from "./MissingCalendarAccess";
import { SignInActions } from "./SignInActions";
import s from "./AuthScreen.module.css";
import mark from "@/assets/mark.svg";

const ClientForm = () => {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [status, saving, error, submit, cancel] = useUnit([
    $status,
    saveClientFx.pending,
    $authError,
    clientSubmitted,
    clientEditCancelled,
  ]);
  const isJson = clientId.trim().startsWith("{");

  const onSubmit = (e: SubmitEvent) => {
    e.preventDefault();
    submit({ clientId, clientSecret });
  };

  return (
    <form className={s.card} onSubmit={onSubmit}>
      <h1 className={s.title}>{t.auth.clientTitle}</h1>
      <p className={s.text}>{t.auth.clientText}</p>
      <label className={s.field}>
        <span>{t.auth.clientIdLabel}</span>
        <textarea
          rows={isJson ? 6 : 2}
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder="1234567890-abc.apps.googleusercontent.com"
          spellCheck={false}
          autoFocus
        />
      </label>
      {!isJson && (
        <label className={s.field}>
          <span>{t.auth.clientSecretLabel}</span>
          <input
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            spellCheck={false}
          />
        </label>
      )}
      {error && <p className={s.error} role="alert">{error}</p>}
      <div className={s.actions}>
        {status?.clientSource === "file" && (
          <Button variant="ghost" onClick={cancel}>
            {t.common.cancel}
          </Button>
        )}
        <Button variant="primary" type="submit" disabled={saving || !clientId.trim()}>
          {t.common.save}
        </Button>
      </div>
    </form>
  );
};

/** Statistics are sent from the first start, before sign-in: so the notice and the way to turn them off are right here.
 *  Read again when the notice about an update comes or goes: its answer may have turned them off, and a read from
 *  before it is dropped */
const StatsLine = () => {
  const updateNotice = useUnit($statsNoticeOpen);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let current = true;
    void readSettings().then((settings) => {
      if (current) setSending(settings.usage_stats);
    });
    return () => {
      current = false;
    };
  }, [updateNotice]);
  if (!sending || updateNotice) return null;
  const turnOff = () => {
    setSending(false);
    void setUsageStats(false, "sign_in").catch(() => setSending(true));
  };
  return (
    <p className={s.hint}>
      {t.stats.authText}{" "}
      <button type="button" className={s.link} onClick={turnOff}>
        {t.stats.off}
      </button>
    </p>
  );
};

const SignIn = ({ compact = false }: { compact?: boolean }) => {
  const [status, signingIn, authError, statusError, accessMissing, signIn, editClient] = useUnit([
    $status,
    $signingIn,
    $authError,
    $statusError,
    $calendarAccessMissing,
    signInClicked,
    clientEditRequested,
  ]);
  const start = useRef<HTMLButtonElement>(null);
  // beside the calendar its bar says it
  const error = authError ?? (compact ? null : statusError);
  return (
    <div className={compact ? s.compact : s.card}>
      {!compact && (
        <>
          <img className={s.logo} src={mark} alt="" />
          <h1 className={s.title}>Calm Calendar</h1>
        </>
      )}
      {accessMissing ? (
        <MissingCalendarAccess startButton={start} />
      ) : (
        <>
          {!compact && <p className={s.text}>{t.auth.tagline}</p>}
          <p className={s.hint}>{t.demo.privacy}</p>
          <p className={s.hint}>{t.demo.access}</p>
          {error && <p className={s.error} role="alert">{error}</p>}
          <Button ref={start} variant="primary" className={s.wide} onClick={() => signIn()} disabled={signingIn}>
            {signingIn ? t.auth.finishInBrowser : t.auth.signIn}
          </Button>
        </>
      )}
      {signingIn && (
        <>
          <p className={s.hint}>{t.auth.tabHint}</p>
          <SignInActions center startButton={start} />
        </>
      )}
      {status?.clientSource === "file" && !signingIn && (
        <button type="button" className={s.link} onClick={() => editClient()}>
          {t.auth.changeClient}
        </button>
      )}
      {!compact && <StatsLine />}
    </div>
  );
};

export const AuthScreen = ({ compact = false }: { compact?: boolean }) => {
  const [status, needsClient, editClient] = useUnit([$status, $needsClient, clientEditRequested]);
  if (!status) return null;
  if (compact) return needsClient ? <Button onClick={editClient}>{t.auth.clientTitle}</Button> : <SignIn compact />;
  return <div className={s.screen}>{needsClient ? <ClientForm /> : <SignIn />}</div>;
};
