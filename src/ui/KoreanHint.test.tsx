// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $calmHintKnown } from "@/model/calm-hint";
import { $koreanHint } from "@/model/korean-hint";
import { openSettingsFx } from "@/model/settings-window";
import { $statsNoticeKnown } from "@/model/stats-notice";
import { $welcomeOpen } from "@/model/welcome";
import { lang, setLang } from "@/shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { KoreanHint } from "./KoreanHint";

vi.mock("@/shared/api/bus", async (real) => ({ ...(await real<object>()), inTauri: true, broadcast: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = (hint: "switched" | "offered" | null) => {
  const openSettings = vi.fn(async () => {});
  const scope = fork({
    values: [[$koreanHint, hint], [$welcomeOpen, false], [$statsNoticeKnown, true], [$calmHintKnown, true]] as never,
    handlers: [[openSettingsFx, openSettings]] as never,
  });
  renderIn(scope, <KoreanHint />);
  return openSettings;
};
const card = () => screen.queryByRole("complementary", { name: "이제 한국어를 지원합니다" });

describe("card about Korean", () => {
  it("is not there when it is not due", () => {
    show(null);
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("the app turned Korean: says why and opens the language setting", async () => {
    setLang("ko");
    const openSettings = show("switched");
    expect(card()?.textContent).toContain("Windows 언어에 맞춰");
    expect(screen.queryByRole("button", { name: "한국어로 바꾸기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "언어 설정 열기" }));
    await vi.waitFor(() => expect(openSettings).toHaveBeenCalledWith("calendar"));
    expect(card()).toBeNull();
  });

  it.each(["en", "ar"] as const)("the app in %s: the card is Korean from left to right and switches the app", (language) => {
    setLang(language);
    const openSettings = show("offered");
    const text = screen.getByText(/빠른 추가를 한국어로/);
    expect(text.closest("[lang]")?.getAttribute("lang")).toBe("ko");
    expect(text.closest("[dir]")?.getAttribute("dir")).toBe("ltr");
    expect(screen.queryByRole("button", { name: "언어 설정 열기" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "한국어로 바꾸기" }));
    expect(lang).toBe("ko");
    expect(openSettings).not.toHaveBeenCalled();
    expect(card()).toBeNull();
  });

  it("the cross, named in Korean, closes it and leaves the language", () => {
    setLang("en");
    show("offered");
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(card()).toBeNull();
    expect(lang).toBe("en");
  });
});
