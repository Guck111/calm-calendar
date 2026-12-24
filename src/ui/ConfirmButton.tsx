import { useEffect, useState } from "react";
import { Told } from "./Told";

type Props = {
  label: string;
  /** what the button says while it asks: "Delete?" */
  question: string;
  onConfirm: () => void;
  className?: string;
  /** added while the button asks */
  askingClassName?: string;
  title?: string;
};

/** A button for something that cannot be taken back: the first press turns it into a question, the second does it.
 *  The question goes away when the focus leaves the button, on Esc or after a wait */
export const ConfirmButton = ({ label, question, onConfirm, className, askingClassName, title }: Props) => {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = window.setTimeout(() => setAsking(false), 5000);
    return () => window.clearTimeout(timer);
  }, [asking]);
  return (
    <>
      <Told text={asking ? question : ""} />
      <button
        type="button"
        className={[className, asking && askingClassName].filter(Boolean).join(" ")}
        onClick={() => (asking ? (setAsking(false), onConfirm()) : setAsking(true))}
        onBlur={() => setAsking(false)}
        onKeyDown={(e) => {
          // Enter held down would answer its own question
          if (e.key === "Enter" && e.repeat) e.preventDefault();
          if (e.key !== "Escape" || !asking) return;
          // only the question goes away, not the form or panel around the button
          e.stopPropagation();
          setAsking(false);
        }}
        title={title}
      >
        {asking ? question : label}
      </button>
    </>
  );
};
