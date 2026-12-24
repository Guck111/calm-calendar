import { combine } from "effector";
import { $calmHintKnown, $calmHintOpen } from "./calm-hint";
import { $statsNoticeKnown, $statsNoticeOpen } from "./stats-notice";
import { $offeredUpdate } from "./update";
import { $welcomeOpen } from "./welcome";

/** One corner card at a time: no card that goes before the Korean and the rating ones is there or may still come */
export const $cornerFree = combine(
  $welcomeOpen,
  $statsNoticeKnown,
  $statsNoticeOpen,
  $calmHintKnown,
  $calmHintOpen,
  $offeredUpdate,
  (welcomeOpen, noticeKnown, noticeOpen, calmHintKnown, calmHintOpen, update) =>
    !welcomeOpen && noticeKnown && !noticeOpen && calmHintKnown && !calmHintOpen && update === null,
);
