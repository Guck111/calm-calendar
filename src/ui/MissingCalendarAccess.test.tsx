// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { createWatch, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $calendarAccessFocused, calendarAccessClosed, calendarAccessRetryClicked } from "@/model/auth";
import { LANGS, setLang, type Lang } from "@/shared/i18n";
import { Provider } from "effector-react";
import { renderIn } from "./app-scope.test-utils";
import { MissingCalendarAccess, PanelHidden } from "./MissingCalendarAccess";

/** Google's consent page as it showed on 2026-12-08 in the language the app asks for:
 *  the list of calendars, the events (both without the final period) and "Select all" */
const GOOGLE_LABELS: Record<Lang, [string, string, string]> = {
  en: ["See the list of Google calendars you’re subscribed to", "View and edit events on all your calendars", "Select all"],
  ru: [
    "Просмотр списка календарей, на которые вы подписаны в Google Календаре",
    "Просмотр и изменение мероприятий во всех ваших календарях",
    "Выбрать все",
  ],
  uk: ["Перегляд списку календарів Google, на які ви підписалися", "Перегляд і редагування подій у всіх календарях", "Вибрати все"],
  be: ["Прагляд спіса календароў Google, на якія вы падпісаліся", "Прагляд і рэдагаванне падзей ува ўсіх вашых календарах", "Выбраць усе"],
  es: ["Ver la lista de los calendarios de Google a los que te has suscrito", "Ver y editar eventos de todos tus calendarios", "Seleccionar todo"],
  fr: ["Consulter la liste des agendas Google auxquels vous êtes abonné", "Afficher et modifier les événements de tous vos agendas", "Tout sélectionner"],
  pt: ["Ver a lista de agendas do Google em que você se inscreveu", "Ver e editar eventos em todas as suas agendas", "Selecionar tudo"],
  de: ["Liste der Google-Kalender, die Sie abonniert haben, abrufen", "Termine in allen Kalendern abrufen und bearbeiten", "Alle auswählen"],
  ja: ["登録している Google カレンダーの一覧の参照", "すべてのカレンダーの予定の表示と編集", "すべて選択"],
  // not seen on the page yet: our translation, to be compared with the page
  ko: ["구독 중인 Google Calendar 목록 보기", "모든 캘린더의 일정 보기 및 수정", "모두 선택"],
  zh: ["查看您订阅的 Google 日历的列表", "查看和修改您在所有日历上的活动", "全选"],
  hi: ["आपने Google के जिन कैलेंडर की सदस्यता ली है उनकी सूची देखना", "अपने सभी कैलेंडर पर इवेंट देखें और उनमें बदलाव करें", "सभी चुनें"],
  ar: ["الاطّلاع على قائمة تقاويم Google التي اشتركت فيها", "عرض الأحداث وتعديلها في جميع تقاويمك", "اختيار الكل"],
  bn: ["আপনার সাবস্ক্রাইব করা Google ক্যালেন্ডারের তালিকা দেখতে", "আপনার ক্যালেন্ডার ইভেন্ট দেখে এবং এডিট করে", "সকল বেছে নিন"],
};

/** quotation marks of each language around a quoted label */
const QUOTES: Record<Lang, [string, string]> = {
  en: ["“", "”"],
  ru: ["«", "»"],
  uk: ["«", "»"],
  be: ["«", "»"],
  es: ["«", "»"],
  fr: ["«\u00a0", "\u00a0»"],
  pt: ["“", "”"],
  de: ["„", "“"],
  ja: ["「", "」"],
  ko: ["‘", "’"],
  zh: ["“", "”"],
  hi: ["“", "”"],
  ar: ["«", "»"],
  bn: ["“", "”"],
};

const scrolled = vi.fn();
Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
  scrolled(this, options);
};

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  scrolled.mockClear();
  vi.restoreAllMocks();
  setLang("ru");
});

describe("calendar access screen", () => {
  it("scrolls itself into view as little as needed and puts the focus on Try again without a second jump", () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    renderIn(fork(), <MissingCalendarAccess />);
    const region = screen.getByRole("region", { name: "Calendar access not granted" });
    expect(scrolled.mock.calls).toEqual([[region, { block: "nearest" }]]);
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(retry);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("shown again after the first time, it leaves the focus and the scroll where they are", () => {
    const scope = fork();
    const first = renderIn(scope, <MissingCalendarAccess />);
    expect(scope.getState($calendarAccessFocused)).toBe(true);
    first.unmount();
    scrolled.mockClear();
    const elsewhere = document.body.appendChild(document.createElement("button"));
    elsewhere.focus();
    renderIn(scope, <MissingCalendarAccess />);
    expect(scrolled).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("appearing while the keyboard is on something else, it scrolls into view but leaves the focus there", () => {
    const scope = fork();
    const elsewhere = document.body.appendChild(document.createElement("input"));
    elsewhere.focus();
    renderIn(scope, <MissingCalendarAccess />);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(elsewhere);
    expect(scope.getState($calendarAccessFocused)).toBe(true);
    elsewhere.remove();
  });

  it("in a hidden side panel it neither scrolls nor takes the focus, and does both once shown", () => {
    const scope = fork();
    const inPanel = (hidden: boolean) => (
      <PanelHidden.Provider value={hidden}>
        <MissingCalendarAccess />
      </PanelHidden.Provider>
    );
    const view = renderIn(scope, inPanel(true));
    expect(scrolled).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
    expect(scope.getState($calendarAccessFocused)).toBe(false);
    view.rerender(<Provider value={scope}>{inPanel(false)}</Provider>);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
  });

  it("Close puts back the button it replaced", async () => {
    const scope = fork();
    const closed = vi.fn();
    createWatch({ unit: calendarAccessClosed, scope, fn: closed });
    renderIn(scope, <MissingCalendarAccess />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Close" })));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each(LANGS)("in %s it quotes both required Google checkboxes word for word, each ticked, and names Select all", (l) => {
    setLang(l);
    const [calendarList, events, selectAll] = GOOGLE_LABELS[l];
    const [open, close] = QUOTES[l];
    renderIn(fork(), <MissingCalendarAccess />);
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([open + calendarList + close, open + events + close]);
    for (const row of rows) expect(row.querySelectorAll("svg")).toHaveLength(2);
    expect(screen.getByText(new RegExp(selectAll))).toBeInstanceOf(HTMLParagraphElement);
  });

  it("Try again asks the model for the same sign-in", async () => {
    const scope = fork();
    const retried = vi.fn();
    createWatch({ unit: calendarAccessRetryClicked, scope, fn: retried });
    renderIn(scope, <MissingCalendarAccess />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(retried).toHaveBeenCalledTimes(1);
  });
});
