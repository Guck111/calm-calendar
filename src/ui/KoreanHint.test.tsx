// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $calmHintKnown } from "@/model/calm-hint";
import { $koreanHintDue } from "@/model/korean-hint";
import { openSettingsFx } from "@/model/settings-window";
import { $statsNoticeKnown } from "@/model/stats-notice";
import { $welcomeOpen } from "@/model/welcome";
import { lang, setLang } from "@/shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { KoreanHint } from "./KoreanHint";

vi.mock("@/shared/api/bus", async (real) => ({ ...(await real<object>()), inTauri: true }));

beforeEach(() => {
  localStorage.clear();
  setLang("ar");
});
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = (due = true) => {
  const openSettings = vi.fn(async () => {});
  const scope = fork({
    values: [[$koreanHintDue, due], [$welcomeOpen, false], [$statsNoticeKnown, true], [$calmHintKnown, true]] as never,
    handlers: [[openSettingsFx, openSettings]] as never,
  });
  renderIn(scope, <KoreanHint />);
  return openSettings;
};
const card = () => screen.queryByRole("complementary", { name: "이제 한국어를 지원합니다" });

describe("card about Korean", () => {
  it("is not there when it is not due", () => {
    show(false);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("is Korean from left to right in an app in Arabic", () => {
    show();
    const text = screen.getByText(/빠른 추가를 한국어로/);
    expect(text.closest("[lang]")?.getAttribute("lang")).toBe("ko");
    expect(text.closest("[dir]")?.getAttribute("dir")).toBe("ltr");
  });

  it("its button opens the language setting and leaves the language", async () => {
    const openSettings = show();
    fireEvent.click(screen.getByRole("button", { name: "언어 설정 열기" }));
    await vi.waitFor(() => expect(openSettings).toHaveBeenCalledWith("calendar"));
    expect(card()).toBeNull();
    expect(lang).toBe("ar");
  });

  it("the cross, named in Korean, closes it without opening anything", () => {
    const openSettings = show();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(card()).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
  });
});
