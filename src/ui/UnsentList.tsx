// The list of the bar over the calendar: what is deleted here and has not reached Google, and how other deletions ended
import { useUnit } from "effector-react";
import type { RefObject } from "react";
import { deletionTakenBack, lineClosed } from "@/model/deletions";
import { $unsentList } from "@/model/unsent";
import { t } from "@/shared/i18n";
import { Button, cx } from "./Button";
import { Close } from "./icons";
import { useLayer } from "./layers";
import { useUnder } from "./useBeside";
import p from "./Popup.module.css";
import s from "./UnsentList.module.css";

export const UnsentList = ({ button, onClose }: { button: RefObject<HTMLButtonElement | null>; onClose: () => void }) => {
  const [{ unsent, ended, hasCutOff }, takeBack, close] = useUnit([$unsentList, deletionTakenBack, lineClosed]);
  const { popup, place } = useUnder(button);
  useLayer(popup, onClose);
  const titleOver = hasCutOff ? t.unsent.titleCutOff : t.unsent.titleEnded;
  const title = unsent.length ? t.unsent.title : titleOver;
  return (
    <div className={cx(p.backdrop, !!place && p.clear)} role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={popup} className={cx(p.dialog, !!place && p.beside)} style={place ?? undefined} role="dialog" aria-modal="true" aria-label={title}>
        <div className={p.head}>
          <h2>{title}</h2>
          <Button variant="ghost" icon onClick={onClose} aria-label={t.common.close} autoFocus>
            <Close />
          </Button>
        </div>
        <ul className={s.list}>
          {unsent.map((row) => (
            <li key={row.id} className={s.row}>
              <div className={s.words}>
                <strong>{row.title}</strong>
                <span className={s.when}>{row.when}</span>
                <span className={cx(s.reason, row.isRefused && s.refused)}>{row.text}</span>
              </div>
              {row.canReturn && (
                <Button variant="ghost" className={s.restore} disabled={row.isSending} onClick={() => takeBack(row.id)} aria-label={`${t.unsent.restore}: ${row.title}, ${row.when}`}>
                  {t.unsent.restore}
                </Button>
              )}
            </li>
          ))}
          {ended.map((row) => (
            <li key={row.id} className={s.row}>
              <div className={s.words}>{row.text}</div>
              <Button variant="ghost" icon onClick={() => close(row.id)} aria-label={`${t.common.close}: ${row.text}`}>
                <Close />
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};
