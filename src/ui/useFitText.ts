import { useLayoutEffect, useRef } from "react";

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
    resized.observe(bar);
    const restyled = new MutationObserver(fit);
    restyled.observe(document.documentElement, { attributes: true });
    document.fonts.addEventListener("loadingdone", fit);
    return () => {
      resized.disconnect();
      restyled.disconnect();
      document.fonts.removeEventListener("loadingdone", fit);
    };
  }, [text]);

  return ref;
};
