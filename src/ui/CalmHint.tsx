import { useUnit } from "effector-react";
import { useEffect } from "react";
import { $calmHintOpen, calmHintClosed, calmHintOpened, calmHintSeen } from "../model/calm-hint";
import { t } from "../shared/i18n";
import { Button } from "./Button";
import { Close } from "./icons";
import s from "./Welcome.module.css";

export const CalmHint = () => {
  const [open, close, openSettings, seen] = useUnit([$calmHintOpen, calmHintClosed, calmHintOpened, calmHintSeen]);
  useEffect(() => {
    if (!open) return;
    const tell = () => document.visibilityState === "visible" && seen();
    tell();
    document.addEventListener("visibilitychange", tell);
    return () => document.removeEventListener("visibilitychange", tell);
  }, [open, seen]);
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
