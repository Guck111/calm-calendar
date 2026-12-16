import { useUnit } from "effector-react";
import { useEffect } from "react";
import { $storeBuild } from "../model/store-build";
import {
  $installFailed,
  $installing,
  $notInstalled,
  $offeredUpdate,
  updateFound,
  updateInstallClicked,
  updateLater,
  updateWanted,
} from "../model/update";
import { subscribe } from "../shared/api/bus";
import { t } from "../shared/i18n";
import { Button } from "./Button";
import { Close } from "./icons";
// the same corner card as "What else Calm Calendar can do"
import s from "./Welcome.module.css";

/** "Version 0.x is out": a newer installer build found on GitHub. In the Store build an update the Store has, without
 *  its number, which the Store does not tell for sure, installed through Windows' own question. Does not take the focus
 *  or cover the calendar */
export const UpdateCard = () => {
  const [store, version, installing, failed, notInstalled, wanted, found, install, later] = useUnit([
    $storeBuild,
    $offeredUpdate,
    $installing,
    $installFailed,
    $notInstalled,
    updateWanted,
    updateFound,
    updateInstallClicked,
    updateLater,
  ]);
  useEffect(
    () => subscribe<string | null>("update-found", found, wanted),
    // Stryker disable next-line ArrayDeclaration: useUnit gives the same functions on every render, so the effect runs once either way
    [wanted, found],
  );
  if (version === null) return null;
  return (
    <aside className={s.card} aria-labelledby="update-title">
      <div className={s.head}>
        <h2 id="update-title" className={s.title}>
          {store ? t.update.storeTitle : t.update.title(version)}
        </h2>
        <Button variant="ghost" icon disabled={installing} onClick={() => later()} aria-label={t.update.later}>
          <Close size={14} />
        </Button>
      </div>
      <p className={s.intro}>{store ? t.update.storeText : t.update.text}</p>
      {(failed || notInstalled) && (
        <p className={s.error} role="alert">
          {store ? t.update.storeFailed : notInstalled === "declined" && !failed ? t.update.declined : t.update.failed}
        </p>
      )}
      <div className={s.actions}>
        <Button variant="ghost" disabled={installing} onClick={() => later()}>
          {t.update.later}
        </Button>
        <Button variant="primary" disabled={installing} onClick={() => install()}>
          {installing ? t.update.installing : t.update.install}
        </Button>
      </div>
    </aside>
  );
};
