import { useUnit } from "effector-react";
import { $calmHintOpen, calmHintClosed, calmHintOpened } from "../model/calm-hint";
import { t } from "../shared/i18n";
import { Button } from "./Button";
import { Close } from "./icons";
import s from "./Welcome.module.css";

export const CalmHint = () => {
  const [open, close, openSettings] = useUnit([$calmHintOpen, calmHintClosed, calmHintOpened]);
  if (!open) return null;
  return (
    <aside className={s.card} aria-labelledby="calm-hint-title">
      <div className={s.head}>
        <h2 id="calm-hint-title" className={s.title}>
          {t.calmHint.title}
        </h2>
        <Button variant="ghost" icon onClick={() => close()} aria-label={t.common.close}>
          <Close size={14} />
        </Button>
      </div>
      <p className={s.intro}>{t.calmHint.text(t.settings.groupLook)}</p>
      <div className={s.actions}>
        <Button variant="primary" onClick={() => openSettings()}>
          {t.calmHint.open}
        </Button>
      </div>
    </aside>
  );
};
