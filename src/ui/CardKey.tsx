import type { ComponentPropsWithRef } from "react";
import { cx } from "./Button";
import c from "./CardKey.module.css";
import k from "./Key.module.css";

/** A key of the card, the form and the reminder: the main one glows in the event's color, the others are plain glass */
export const CardKey = ({ main, join = false, className, ...rest }: ComponentPropsWithRef<"button"> & { main: boolean; join?: boolean }) => (
  <button type="button" className={cx(k.key, main ? k.accentGlass : k.glass, c.key, join && c.join, className)} {...rest} />
);
