import { useState } from "react";

/** State that counts only while the key is the one it was set under, null otherwise: a text is gone with the language
 *  it was written in. The key is read when the state is set, not when it was drawn: an answer may come after a change */
export const useStateFor = <T>(keyNow: () => string): [T | null, (value: T | null) => void] => {
  const [state, setState] = useState<{ key: string; value: T } | null>(null);
  const set = (value: T | null) => setState(value === null ? null : { key: keyNow(), value });
  const kept = state?.key === keyNow() ? state : null;
  if (state !== kept) setState(null);
  return [kept && kept.value, set];
};
