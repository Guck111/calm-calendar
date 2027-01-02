import { useUnit } from "effector-react";
import { $waitingDrafts } from "@/model/waiting-drafts";
import { t } from "@/shared/i18n";
import { titleOf } from "@/shared/lib/title";
import s from "./EventEditor.module.css";
import { TitlePhrase } from "./TitlePhrase";
import { Told } from "./Told";

/** In the form: the drafts sent meanwhile, which open after it */
export const WaitingDrafts = () => {
  const titles = useUnit($waitingDrafts).map(titleOf).join(", ");
  return (
    <>
      {titles && (
        <p className={s.waiting} aria-hidden>
          <TitlePhrase phrase={t.editor.opensAfter} title={titles} />
        </p>
      )}
      <Told text={titles && t.editor.opensAfter(titles)} />
    </>
  );
};
