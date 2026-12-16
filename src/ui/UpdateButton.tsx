import { useUnit } from "effector-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { $installing, $updateVersion, updateInstallClicked } from "../model/update";
import { t } from "../shared/i18n";
import { Button } from "./Button";
import p from "./Popup.module.css";
import s from "./UpdateButton.module.css";

const Confirm = ({ onClose, onUpdate }: { onClose: () => void; onUpdate: () => void }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className={p.backdrop} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={p.dialog} role="dialog" aria-modal="true" aria-labelledby="update-confirm-title">
        <div className={p.head}>
          <h2 id="update-confirm-title">{t.update.confirmTitle}</h2>
        </div>
        <p className={s.text}>{t.update.confirmText}</p>
        <div className={s.actions}>
          <Button variant="ghost" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button variant="primary" onClick={onUpdate} autoFocus>
            {t.update.now}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};

/** "Update" next to the sync time in the sidebar, in both builds, for as long as a newer version is found: "Later" on
 *  the corner card does not put it away, as updates often carry fixes that matter */
export const UpdateButton = () => {
  const [version, installing, install] = useUnit([$updateVersion, $installing, updateInstallClicked]);
  const [asking, setAsking] = useState(false);
  if (version === null) return null;
  return (
    <>
      <button type="button" className={s.update} disabled={installing} onClick={() => setAsking(true)}>
        {installing ? t.update.installing : t.update.now}
      </button>
      {asking && (
        <Confirm
          onClose={() => setAsking(false)}
          onUpdate={() => {
            setAsking(false);
            install();
          }}
        />
      )}
    </>
  );
};
