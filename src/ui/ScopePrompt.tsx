// Delete in the card and the form, and the question which days of a series a save or a deletion is for.
import { useUnit } from "effector-react";
import type { MouseEvent } from "react";
import { $busy, $onlyThisOccurrence, $recurrenceEdited, scopeCancelled, scopeChosen, $sharedOccurrence } from "@/model/editor";
import { t } from "@/shared/i18n";
import { Button } from "./Button";
import { CardKey } from "./CardKey";
import s from "./EventEditor.module.css";

type DeleteProps = {
  busy: boolean;
  onConfirm: () => void;
  /** opened with the Delete key: the button is focused, Enter deletes */
  armed?: boolean;
};

/** Deletes with one press: instead of "Really delete?" there is "Undo" after deletion (model/undo.ts).
 *  For a series occurrence, first the question "only this or this and following" */
export const DeleteButton = ({ busy, onConfirm, armed = false }: DeleteProps) => (
  <Button danger variant="ghost" disabled={busy} autoFocus={armed} onClick={onConfirm}>
    {t.editor.delete}
  </Button>
);

export const fieldsAreValid = (e: MouseEvent<HTMLButtonElement>) => (e.currentTarget.form as HTMLFormElement).reportValidity();

/** Question before saving or deleting a series occurrence */
export const ScopePrompt = ({ kind }: { kind: "save" | "delete" }) => {
  const [busy, edited, onlyThisShared, shared, choose, cancel] = useUnit([
    $busy,
    $recurrenceEdited,
    $onlyThisOccurrence,
    $sharedOccurrence,
    scopeChosen,
    scopeCancelled,
  ]);
  const onlyThis = kind === "save" && onlyThisShared;
  // a new rule can only start from this occurrence
  const onlyFollowing = kind === "save" && edited && !onlyThis;
  const title = kind === "save" ? t.scope.saveTitle : t.scope.deleteTitle;
  return (
    <div className={s.scope} role="group" aria-label={title}>
      <p className={s.scopeTitle}>{title}</p>
      {onlyFollowing && <p className={s.note}>{t.scope.ruleChanged}</p>}
      {onlyThis && shared === "later" && <p className={s.note}>{t.scope.sharedSeries}</p>}
      <div className={s.actions}>
        <div className={s.spacer} />
        <Button variant="ghost" onClick={() => cancel()} disabled={busy}>
          {t.common.cancel}
        </Button>
        {kind === "delete" ? (
          // both choices of a deletion are red, without fill: red text on a colored key is unreadable
          <>
            <Button danger onClick={() => choose("this")} disabled={busy} autoFocus>
              {t.scope.this}
            </Button>
            <Button danger onClick={() => choose("following")} disabled={busy}>
              {t.scope.following}
            </Button>
          </>
        ) : (
          <>
            {!onlyFollowing && (
              <CardKey main onClick={(e) => fieldsAreValid(e) && choose("this")} disabled={busy} autoFocus>
                {t.scope.this}
              </CardKey>
            )}
            {!onlyThis && (
              <CardKey
                main={onlyFollowing}
                onClick={(e) => fieldsAreValid(e) && choose("following")}
                disabled={busy}
                autoFocus={onlyFollowing}
              >
                {t.scope.following}
              </CardKey>
            )}
          </>
        )}
      </div>
    </div>
  );
};
