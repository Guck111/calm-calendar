import s from "./Told.module.css";

/** What a screen reader says when the text changes; what is on screen says it to everyone else. It has to be in the page
 *  before the text comes: a region added together with its text is often not read */
export const Told = ({ text }: { text: string }) => (
  <span className={s.told} role="status">
    {text}
  </span>
);
