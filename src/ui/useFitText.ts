import { useLayoutEffect, useRef } from "react";
import { localeVersion } from "../shared/i18n";

const MIN_SIZE = 12;

export const useFitText = <T extends HTMLElement>(text: string) => {
  const ref = useRef<T>(null);

  useLayoutEffect(() => {
    const el = ref.current!;
    const bar = el.parentElement!;
    const overflows = () => el.scrollWidth > el.clientWidth || bar.scrollWidth > bar.clientWidth;
    const fit = () => {
      el.style.fontSize = "";
      let size = parseFloat(getComputedStyle(el).fontSize);
      while (size > MIN_SIZE && overflows()) {
        size -= 1;
        el.style.fontSize = `${size}px`;
      }
    };
    fit();
    const resized = new ResizeObserver(fit);
    const neighbours = [...bar.children].filter((child) => child !== el && child.hasChildNodes());
    [bar, ...neighbours].forEach((box) => resized.observe(box));
    const changed = new MutationObserver(fit);
    changed.observe(document.documentElement, { attributes: true });
    changed.observe(bar, { childList: true });
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      resized.disconnect();
      changed.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [text, localeVersion]);

  return ref;
};
