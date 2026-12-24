import { useUnit } from "effector-react";
import { $koreanHintOpen, koreanHintClosed, koreanHintOpened } from "@/model/korean-hint";
import { koreanHint } from "@/shared/i18n/korean-hint";
import { HintCard } from "./HintCard";

export const KoreanHint = () => {
  const [open, close, openSettings] = useUnit([$koreanHintOpen, koreanHintClosed, koreanHintOpened]);
  if (!open) return null;
  return (
    <HintCard title={koreanHint.title} action={koreanHint.open} onAction={() => openSettings()} onClose={() => close()} closeLabel={koreanHint.close} lang="ko">
      {koreanHint.text}
    </HintCard>
  );
};
