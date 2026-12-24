// The card that says the app speaks Korean now. Korean in every language of the app: it is for those who read it
import { ko } from "./ko";

export const koreanHint = {
  title: "이제 한국어를 지원합니다",
  close: ko.common.close,
  /** the app followed Windows and turned Korean by itself */
  switched: {
    text: `Calm Calendar의 언어가 Windows 언어에 맞춰 한국어로 바뀌었습니다. 빠른 추가에도 한국어로 입력할 수 있습니다. 다른 언어를 사용하려면 설정(${ko.settings.groupCalendar})을 여세요.`,
    action: "언어 설정 열기",
  },
  /** the app is in another language */
  offered: {
    text: `화면과 날짜, 빠른 추가를 한국어로 사용할 수 있습니다. 언어는 설정(${ko.settings.groupCalendar})에서 언제든지 바꿀 수 있습니다.`,
    action: "한국어로 바꾸기",
  },
};
