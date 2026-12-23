import { useUnit } from "effector-react";
import { useEffect } from "react";
import { $statsNoticeOpen, $turnOffFailed, noticeAnsweredInSettings, noticeKept, noticeTurnedOff } from "../model/stats-notice";
import { $offeredUpdate } from "../model/update";
import { subscribe } from "../shared/api/bus";
import { t } from "../shared/i18n";
import { Button } from "./Button";
// the same corner card as "What else Calm Calendar can do"
import s from "./Welcome.module.css";

/** Once, after an update from a version without usage statistics or from one that sent less. It has no close button:
 *  it waits for one of the two answers, and gives the corner to an update being installed */
export const StatsNotice = () => {
  const [open, update, failed, keep, turnOff, answeredInSettings] = useUnit([
    $statsNoticeOpen,
    $offeredUpdate,
    $turnOffFailed,
    noticeKept,
    noticeTurnedOff,
    noticeAnsweredInSettings,
  ]);
  // only while the notice is on screen: the switch in the Settings window answers it too
  useEffect(() => {
    if (!open) return;
    return subscribe("stats-notice-answered", () => answeredInSettings());
  }, [open, answeredInSettings]);
  if (!open || update !== null) return null;
  return (
    <aside className={s.card} aria-labelledby="stats-notice-title">
      <h2 id="stats-notice-title" className={s.title}>
        {t.stats.title}
      </h2>
      <p className={s.intro}>{t.stats.updateText(t.settings.groupHelp)}</p>
      {failed && (
        <p className={s.error} role="alert">
          {t.errors.settingFailed}
        </p>
      )}
      <div className={s.actions}>
        <Button variant="ghost" onClick={() => turnOff()}>
          {t.stats.off}
        </Button>
        <Button variant="primary" onClick={() => keep()}>
          {t.stats.keep}
        </Button>
      </div>
    </aside>
  );
};
