// Settings → Help: the lines that lead out of the app
import { openExternal } from "@/shared/api/open";
import { t } from "@/shared/i18n";
import { TELEGRAM_CHANNEL_URL } from "@/shared/lib/feedback";
import { Button } from "./Button";
import s from "./Settings.module.css";

export const HelpLinks = () => (
  <section className={s.section}>
    <h4>{t.settings.telegram}</h4>
    <small className={s.sectionText}>{t.settings.telegramText}</small>
    <div>
      <Button onClick={() => void openExternal(TELEGRAM_CHANNEL_URL)}>{t.settings.telegramOpen}</Button>
    </div>
  </section>
);
