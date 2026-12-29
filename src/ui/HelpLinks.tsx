// Settings → Help: the lines that lead out of the app
import type { ReactNode } from "react";
import { openExternal } from "@/shared/api/open";
import { t } from "@/shared/i18n";
import { GITHUB_ISSUES_URL, TELEGRAM_CHANNEL_URL } from "@/shared/lib/feedback";
import { Button } from "./Button";
import s from "./Settings.module.css";

type Props = { title: string; action: string; url: string; children?: ReactNode };

const HelpLink = ({ title, action, url, children }: Props) => (
  <section className={s.section}>
    <h4>{title}</h4>
    {children}
    <div>
      <Button onClick={() => void openExternal(url)}>{action}</Button>
    </div>
  </section>
);

export const HelpLinks = () => (
  <>
    <HelpLink title={t.settings.telegram} action={t.settings.telegramOpen} url={TELEGRAM_CHANNEL_URL}>
      <small className={s.sectionText}>{t.settings.telegramText}</small>
    </HelpLink>
    <HelpLink title="GitHub" action={t.settings.githubOpen} url={GITHUB_ISSUES_URL} />
  </>
);
