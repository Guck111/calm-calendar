// The bar over the calendar: it did not load or is offline, and what is deleted here and has not reached Google. One bar
// for all of it, so that the calendar moves down once
import { useUnit } from "effector-react";
import { useEffect, useRef, useState } from "react";
import { $offlineText } from "@/model/connection";
import { $loadError, $loading } from "@/model/events";
import { retryClicked } from "@/model/sync";
import { $hasUnseen, $unsentList, barHidden, windowUsed } from "@/model/unsent";
import { t } from "@/shared/i18n";
import { cx } from "./Button";
import { Close } from "./icons";
import { UnsentList } from "./UnsentList";
import s from "./StateBar.module.css";

/** Retry happens on its own anyway after 5 seconds, 15 seconds and a minute (model/sync) */
const Retry = () => {
  const [loading, retry] = useUnit([$loading, retryClicked]);
  return (
    <button type="button" className={s.action} onClick={() => retry()} disabled={loading}>
      {loading ? t.sync.retrying : t.sync.retry}
    </button>
  );
};

export const StateBar = () => {
  const [loadError, offline, { words }, hide, hasUnseen, used] = useUnit([$loadError, $offlineText, $unsentList, barHidden, $hasUnseen, windowUsed]);
  const [isOpen, setOpen] = useState(false);
  const show = useRef<HTMLButtonElement>(null);
  const trouble = loadError ?? offline;
  const told = Object.values(words).filter(Boolean);
  const hasList = told.length > 0;
  // the last row is gone, and so is the list: the next one does not open it
  if (isOpen && !hasList) setOpen(false);
  useEffect(() => {
    if (!hasUnseen) return;
    const onUse = () => used();
    window.addEventListener("pointerdown", onUse, true);
    window.addEventListener("keydown", onUse, true);
    return () => {
      window.removeEventListener("pointerdown", onUse, true);
      window.removeEventListener("keydown", onUse, true);
    };
  }, [hasUnseen, used]);
  const isShown = !!trouble || hasList;
  return (
    <>
      {/* always in the page: a region that comes together with its text is often not read */}
      <div className={cx(isShown && s.bar, !!trouble && s.trouble)} role="status">
        {trouble && <span>{trouble}</span>}
        {words.unsent && <span>{words.unsent}</span>}
        {words.refused && <span className={s.refused}>{words.refused}</span>}
        {words.ended && <span>{words.ended}</span>}
        {hasList && (
          <button ref={show} type="button" className={cx(s.action, s.show)} aria-haspopup="dialog" onClick={() => setOpen(true)}>
            {t.unsent.show}
          </button>
        )}
        {trouble && <Retry />}
        {hasList && (
          <button type="button" className={cx(s.action, s.close)} onClick={() => hide()} aria-label={`${t.common.close}: ${told.join(". ")}`}>
            <Close />
          </button>
        )}
      </div>
      {isOpen && hasList && <UnsentList button={show} onClose={() => setOpen(false)} />}
    </>
  );
};
