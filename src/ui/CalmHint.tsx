import { useUnit } from "effector-react";
import { useEffect } from "react";
import { $calmHintOpen, calmHintClosed, calmHintOpened, calmHintSeen, styleChanged } from "../model/calm-hint";
import { t } from "../shared/i18n";
import { followAppearance } from "../shared/lib/appearance";
import { Button } from "./Button";
import { Close } from "./icons";
import s from "./Welcome.module.css";

export const CalmHint = () => {
  const [open, close, openSettings, seen, restyled] = useUnit([$calmHintOpen, calmHintClosed, calmHintOpened, calmHintSeen, styleChanged]);
  // Stryker disable next-line ArrayDeclaration: useUnit gives the same function on every render, so the effect runs once either way
  useEffect(() => followAppearance(() => restyled()), [restyled]);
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
