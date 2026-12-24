import { type ReactNode, useId } from "react";
import { t } from "@/shared/i18n";
import { Button } from "./Button";
import { Close } from "./icons";
// the same corner card as "What else Calm Calendar can do"
import s from "./Welcome.module.css";

type Props = {
  title: string;
  children: ReactNode;
  action: string;
  onAction: () => void;
  onClose: () => void;
  closeLabel?: string;
  /** the language of a card that is not in the language of the app; one written from left to right */
  lang?: string;
};

/** News in the corner with one action and a cross. Does not take the focus or cover the calendar */
export const HintCard = ({ title, children, action, onAction, onClose, closeLabel = t.common.close, lang }: Props) => {
  const id = useId();
  return (
    <aside className={s.card} aria-labelledby={id}>
      <div className={s.words} lang={lang} dir={lang && "ltr"}>
        <div className={s.head}>
          <h2 id={id} className={s.title}>
            {title}
          </h2>
          <Button variant="ghost" icon onClick={onClose} aria-label={closeLabel}>
            <Close size={14} />
          </Button>
        </div>
        <p className={s.intro}>{children}</p>
        <div className={s.actions}>
          <Button variant="primary" onClick={onAction}>
            {action}
          </Button>
        </div>
      </div>
    </aside>
  );
};
