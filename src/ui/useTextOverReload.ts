import { useEffect, useRef, useState } from "react";
import { beforeReload } from "../shared/lib/reload";

export const useTextOverReload = (name: string): [string, (text: string) => void] => {
  const key = `calm.typed.${name}`;
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? "");
  const latest = useRef(text);
  latest.current = text;
  useEffect(() => {
    sessionStorage.removeItem(key);
    return beforeReload(() => sessionStorage.setItem(key, latest.current));
  }, [key]);
  return [text, setText];
};
