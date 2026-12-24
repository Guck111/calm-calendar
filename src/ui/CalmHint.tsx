import { useUnit } from "effector-react";
import { useEffect } from "react";
import { $calmHintOpen, calmHintClosed, calmHintOpened, calmHintSeen } from "@/model/calm-hint";
import { t } from "@/shared/i18n";
import { HintCard } from "./HintCard";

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
    <HintCard title={t.calmHint.title} action={t.calmHint.open} onAction={() => openSettings()} onClose={() => close()}>
      {t.calmHint.text(t.settings.groupLook)}
    </HintCard>
  );
};
