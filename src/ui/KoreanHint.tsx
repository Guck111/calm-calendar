import { useUnit } from "effector-react";
import { $koreanHintOpen, koreanChosen, koreanHintClosed, languageSettingOpened } from "@/model/korean-hint";
import { koreanHint } from "@/shared/i18n/korean-hint";
import { HintCard } from "./HintCard";

export const KoreanHint = () => {
  const [hint, close, openSetting, choose] = useUnit([$koreanHintOpen, koreanHintClosed, languageSettingOpened, koreanChosen]);
  if (!hint) return null;
  const { text, action } = koreanHint[hint];
  return (
    <HintCard
      title={koreanHint.title}
      action={action}
      onAction={() => (hint === "switched" ? openSetting() : choose())}
      onClose={() => close()}
      closeLabel={koreanHint.close}
      lang="ko"
    >
      {text}
    </HintCard>
  );
};
