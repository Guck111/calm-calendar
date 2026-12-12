import type { ComponentPropsWithRef } from "react";
import { cx } from "./Button";
import c from "./CardKey.module.css";
import k from "./Key.module.css";

type Props = ComponentPropsWithRef<"button"> & { main: boolean; wide?: boolean; join?: boolean };

/** A key of the card, the form and the reminder: the main one glows in the event's color, the others are plain glass;
 *  Save is wider, Join is taller */
export const CardKey = ({ main, wide = false, join = false, className, ...rest }: Props) => (
  <button type="button" className={cx(k.key, main ? k.accentGlass : k.glass, c.key, wide && c.wide, join && c.join, className)} {...rest} />
);
