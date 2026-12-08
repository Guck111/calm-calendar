import { useUnit } from "effector-react";
import { Fragment, type RefObject, useEffect, useRef, useState } from "react";
import { $signInActionsFocused, type AccessBlock, blockKey, copySignInLinkFx, signInCancelClicked, signInReopenClicked } from "../model/auth";
import { t } from "../shared/i18n";
import s from "./SignInActions.module.css";

/** While waiting for the browser with sign-in: the tab could have got lost or the person changed their mind — without a way out they'd wait 5 minutes.
 *  The button that started the sign-in is disabled or gone by now: the keyboard moves on to the first way out beside it,
 *  and back to that button once the sign-in ends, if it is still there and the keyboard did not move on meanwhile.
 *  Started by "Try again", which is gone, the focus goes back to startButton, the button the sign-in screen replaced.
 *  block: the "Give access" block it stands in */
export const SignInActions = ({
  center = false,
  block,
  startButton,
}: {
  center?: boolean;
  block?: AccessBlock;
  startButton?: RefObject<HTMLButtonElement | null>;
}) => {
  const [reopen, copy, cancel, focusedAt] = useUnit([signInReopenClicked, copySignInLinkFx, signInCancelClicked, $signInActionsFocused]);
  const takesFocus = focusedAt === (block ? blockKey(block) : null);
  const [result, setResult] = useState<{ text: string; flip: boolean } | null>(null);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(
    () => {
      const before = document.activeElement ?? document.body;
      if (!takesFocus || !before.matches("body, :disabled")) return;
      // Stryker disable next-line OptionalChaining: the effect runs after mount, when the ref is always set
      first.current?.focus();
      return () => {
        const back = before === document.body ? startButton?.current : before;
        if (document.activeElement === document.body && back instanceof HTMLElement) back.focus();
      };
    },
    // Stryker disable next-line ArrayDeclaration: any constant list of dependencies runs the effect once, like an empty one
    [],
  );
  useEffect(() => {
    const shown = setTimeout(() => setResult(null), 2000);
    return () => clearTimeout(shown);
  }, [result]);
  // each click flips the key, so the live line gets new text even with the same words: kept text is not announced again
  const copied = (ok: boolean) => setResult((last) => ({ text: ok ? t.auth.linkCopied : t.auth.copyFailed, flip: !last?.flip }));
  return (
    <>
      <div className={center ? `${s.row} ${s.center}` : s.row}>
        <button ref={first} type="button" className={s.link} onClick={() => reopen()}>
          {t.auth.reopen}
        </button>
        <button type="button" className={s.link} onClick={() => void copy().then((ok) => ok !== null && copied(ok), () => copied(false))}>
          {t.auth.copyLink}
        </button>
        <button type="button" className={s.link} onClick={() => cancel()}>
          {t.common.cancel}
        </button>
      </div>
      <p className={center ? `${s.hint} ${s.center}` : s.hint}>
        <span aria-live="polite">{result && <Fragment key={String(result.flip)}>{result.text}</Fragment>}</span>
        {!result && t.auth.pasteHint}
      </p>
    </>
  );
};
