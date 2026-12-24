// The card that says the app speaks Korean now. Korean in every language of the app: it is for those who read it
import { ko } from "./ko";

export const koreanHint = {
  title: "이제 한국어를 지원합니다",
  text: `화면과 날짜, 빠른 추가를 한국어로 사용할 수 있습니다. 언어는 설정(${ko.settings.groupCalendar})에서 언제든지 바꿀 수 있습니다.`,
  open: "언어 설정 열기",
  close: ko.common.close,
};
