import type { ComponentPropsWithRef } from "react";
import s from "./Button.module.css";

type Props = ComponentPropsWithRef<"button"> & {
  variant?: "default" | "primary" | "ghost";
  danger?: boolean;
  icon?: boolean;
};

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

export const Button = ({ variant = "default", danger, icon, className, type = "button", ...rest }: Props) => (
  <button
    // oxlint-disable-next-line react/button-has-type -- "button" unless the caller asks for another
    type={type}
    className={cx(
      s.button,
      variant === "primary" && s.primary,
      variant === "ghost" && s.ghost,
      danger && s.danger,
      icon && s.icon,
      className,
    )}
    {...rest}
  />
);

export { cx };
