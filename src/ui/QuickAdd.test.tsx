// @vitest-environment jsdom
// @ts-expect-error type error without @types/node package
import process from "node:process";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { localeChanged } from "@/model/locale";
import { quickTyped } from "@/model/quick-line";
import { setCurrent } from "@/shared/api/active-account";
import { calendarRef } from "@/shared/api/ref";
import type { EventDraft } from "@/shared/api/types";
import { saveFormatSetting, saveLangSetting, setFormat, setLang, t } from "@/shared/i18n";
import { newDraft } from "@/model/event-draft";
import { QuickAdd, type QuickAddHandle } from "./QuickAdd";
import { renderRedrawn } from "./redraw.test-utils";

// Wednesday, 4 November 2026, 18:00
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 4, 18, 0));
  setLang("en");
  localeChanged();
});
afterEach(() => {
  cleanup();
  quickTyped("");
  vi.useRealTimers();
  setLang("ru");
});

const CALENDARS = [
  { id: "me", name: "Personal" },
  { id: "work", name: "Work" },
];

const show = ({
  calendars = CALENDARS,
  variant,
  onCreate = vi.fn(async (_d: EventDraft) => {}),
}: {
  calendars?: { id: string; name: string }[];
  variant?: "main" | "widget" | "popup";
  onCreate?: (d: EventDraft) => Promise<void>;
} = {}) => {
  const onExpand = vi.fn();
  const ref = createRef<QuickAddHandle>();
  renderRedrawn(() => <QuickAdd ref={ref} calendars={calendars} onCreate={onCreate} onExpand={onExpand} variant={variant} />);
  const input = screen.getByRole("textbox", { name: "Quick add an event" }) as HTMLInputElement;
  return { input, onCreate, onExpand, ref };
};

const type = (input: HTMLInputElement, text: string) => fireEvent.change(input, { target: { value: text } });
const preview = () => screen.queryByRole("button");

describe("the key cap", () => {
  it("the panel's line has a sparkle in front, shows its key, N, and tells it to screen readers", () => {
    const { input } = show();
    expect(input.closest("label")?.querySelector("svg")).not.toBeNull();
    expect(input.getAttribute("aria-keyshortcuts")).toBe("N");
    expect(screen.getByText("N").tagName).toBe("KBD");
  });

  it("the widget has neither the sparkle nor the key; the hotkey window has the panel's sparkle but not its key", () => {
    const { input } = show({ variant: "widget" });
    expect(input.closest("label")?.querySelector("svg")).toBeNull();
    expect(input.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(screen.queryByText("N")).toBeNull();
    cleanup();
    const popup = show({ variant: "popup" });
    expect(popup.input.closest("label")?.querySelector("svg")).not.toBeNull();
    expect(popup.input.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(screen.queryByText("N")).toBeNull();
  });
});

describe("quick add", () => {
  it("the side panel and the hotkey window show an example, the widget a short hint", () => {
    show();
    expect(screen.getByPlaceholderText("e.g. Fri 7pm dinner")).toBeTruthy();
    cleanup();
    show({ variant: "widget" });
    expect(screen.getByPlaceholderText("+ New event")).toBeTruthy();
    cleanup();
    show({ variant: "popup" });
    expect(screen.getByPlaceholderText("e.g. tomorrow 7pm English class 50 min")).toBeTruthy();
  });

  it("an empty line shows no preview and Enter does nothing", () => {
    const { input, onCreate } = show();
    expect(input.value).toBe("");
    type(input, "   ");
    expect(preview()).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("the preview shows the title, the time, the calendar and the place", () => {
    const { input } = show();
    type(input, "standup tomorrow 9am #work @Office_Gdynia half an hour");
    const text = preview()?.textContent ?? "";
    expect(text).toContain("Standup");
    expect(text).toContain("Work");
    expect(text).toContain("Office Gdynia");
    expect(text).toContain("Enter or click to add · Ctrl+Enter for details");
  });

  it("the title, the calendar and the place stand on lines of their own, and only those that are there", () => {
    const own = () => [...document.querySelectorAll("[class*=_title_], [class*=_name_]")].map((line) => line.textContent);
    const { input } = show();
    type(input, "standup tomorrow 9am #work @Office_Gdynia");
    expect(own()).toEqual(["Standup", "Work", "Office Gdynia"]);
    type(input, "standup tomorrow 9am");
    expect(own()).toEqual(["Standup", "Personal"]);
  });

  it("without a calendar in the line the first one is named", () => {
    const { input } = show();
    type(input, "tomorrow 7pm gym");
    expect(preview()?.textContent).toContain("Personal");
  });

  it("no calendars: nothing to name and nothing to add to", async () => {
    const { input, onCreate } = show({ calendars: [] });
    type(input, "tomorrow 7pm gym");
    expect(preview()?.textContent).not.toContain("Personal");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("No calendar you can add events to")).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("Enter creates the event in the first calendar and clears the line", async () => {
    const { input, onCreate } = show();
    type(input, "tomorrow 7pm English class 50 min");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input.value).toBe(""));
    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({ calendarId: "me", title: "English class", startDate: "2026-11-05", startTime: "19:00", endTime: "19:50" }),
    );
  });

  it.each([{ ctrlKey: false }, { ctrlKey: true }])("a time counted from now is counted from Enter and not from the last key ($ctrlKey)", async ({ ctrlKey }) => {
    const { input, onCreate, onExpand } = show();
    type(input, "call in 30 min");
    vi.setSystemTime(new Date(2026, 10, 4, 18, 40, 20));
    fireEvent.keyDown(input, { key: "Enter", ctrlKey });
    await waitFor(() => expect(input.value).toBe(""));
    expect(ctrlKey ? onExpand : onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: "Call", startDate: "2026-11-04", startTime: "19:10", endTime: "20:10" }));
  });

  it("a time counted from now is counted from Enter in Korean too, in the night the clock goes back", async () => {
    const moment = new Date(2026, 9, 25, 1, 30);
    vi.setSystemTime(moment);
    const { input, onCreate } = show();
    type(input, "30분 후 회의");
    vi.setSystemTime(new Date(moment.getTime() + 59 * 60_000));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ startTime: "02:59" })));
  });

  it("any other time is the one of the hint, also when its words mean another day by now", async () => {
    const { input, onCreate } = show();
    type(input, "18:30 call");
    vi.setSystemTime(new Date(2026, 10, 4, 18, 40));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ startDate: "2026-11-04", startTime: "18:30" })));
  });

  it("a screen reader is told that the event is saved, anew for each, and not of a refused one", async () => {
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    const { input } = show({ onCreate });
    const told = () => document.querySelector('span[aria-live="polite"]')?.textContent;
    const add = async () => {
      type(input, "tomorrow 7pm Lunch");
      await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));
    };
    expect(told()).toBe("");
    await add();
    expect(told()).toBe("Saved: Lunch");
    onCreate.mockRejectedValueOnce({ message: "no" });
    await add();
    expect(told()).toBe("");
  });

  it("a click on the preview creates the event too", async () => {
    const { input, onCreate } = show();
    type(input, "tomorrow 7pm gym");
    fireEvent.click(preview() as HTMLElement);
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
  });

  it("the preview doesn't take the focus from the line", () => {
    const { input } = show();
    type(input, "tomorrow 7pm gym");
    expect(fireEvent.mouseDown(preview() as HTMLElement)).toBe(false);
  });

  it("Ctrl+Enter and Ctrl+click open the full form, even without a title", () => {
    const { input, onExpand, onCreate } = show();
    type(input, "tomorrow 7pm");
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(onExpand).toHaveBeenCalledWith(expect.objectContaining({ title: "", startTime: "19:00" }));
    // the form shows only the fields its draft has
    const ofNewEvent = newDraft("me", new Date(), false);
    expect(Object.keys(onExpand.mock.calls[0][0] as object)).toEqual(expect.arrayContaining(Object.keys(ofNewEvent)));
    const { timeZone, guests, addMeet, attachments, reminders } = ofNewEvent;
    expect(onExpand).toHaveBeenCalledWith(expect.objectContaining({ timeZone, guests, addMeet, attachments, reminders }));
    expect(input.value).toBe("");
    type(input, "tomorrow 8pm gym");
    fireEvent.click(preview() as HTMLElement, { metaKey: true });
    expect(onExpand).toHaveBeenCalledTimes(2);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("Ctrl+Enter before the calendars came keeps the line: the one named in it is not known yet", () => {
    const { input, onExpand } = show({ calendars: [] });
    type(input, "tomorrow 7pm gym #work");
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(screen.getByText(t.errors.noWritableCalendar)).toBeTruthy();
    expect(onExpand).not.toHaveBeenCalled();
    expect(input.value).toBe("tomorrow 7pm gym #work");
    cleanup();
    const later = show();
    expect(screen.queryByText(t.errors.noWritableCalendar)).toBeNull();
    expect(preview()?.textContent).toContain("Work");
    fireEvent.keyDown(later.input, { key: "Enter", ctrlKey: true });
    expect(later.onExpand).toHaveBeenCalledWith(expect.objectContaining({ calendarId: "work", title: "Gym" }));
  });

  it("a line without a title asks for one; typing takes the message away", async () => {
    const { input, onCreate } = show();
    type(input, "tomorrow 7pm");
    expect(preview()?.textContent).toContain("no title");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("Add a title")).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
    type(input, "tomorrow 7pm gym");
    expect(screen.queryByText("Add a title")).toBeNull();
  });

  it("a time the clock doesn't have asks to check it", async () => {
    const { input, onCreate } = show();
    type(input, "tomorrow 9:75 meeting");
    expect(preview()?.textContent).toContain("Check the date and time");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("Check the date and time")).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("a failed save keeps the line and shows why; an error without a message says it generally", async () => {
    const onCreate = vi.fn(async (_d: EventDraft) => {
      throw { message: "Google said no" };
    });
    const { input } = show({ onCreate });
    type(input, "tomorrow 7pm gym");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("Google said no")).toBeTruthy();
    expect(input.value).toBe("tomorrow 7pm gym");
    expect(input.disabled).toBe(false);
    onCreate.mockImplementationOnce(async () => {
      throw "offline";
    });
    type(input, "tomorrow 7pm gym");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("Couldn't create the event")).toBeTruthy();
  });

  it("the reason stays with a line that left the screen, as for a new sign-in, until the line changes", async () => {
    const onCreate = vi.fn(async (_d: EventDraft) => Promise.reject({ kind: "not_signed_in", message: "Please sign in again" }));
    type(show({ onCreate }).input, "tomorrow 7pm gym");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(await screen.findByText("Please sign in again")).toBeTruthy();
    cleanup();
    const { input } = show();
    expect(input.value).toBe("tomorrow 7pm gym");
    expect(screen.getByText("Please sign in again")).toBeTruthy();
    type(input, "tomorrow 8pm gym");
    expect(screen.queryByText("Please sign in again")).toBeNull();
  });

  it("while it is being saved the line is locked and a second Enter sends nothing", async () => {
    let done = () => {};
    const onCreate = vi.fn(() => new Promise<void>((r) => (done = r)));
    const { input } = show({ onCreate });
    type(input, "tomorrow 7pm gym");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.disabled).toBe(true);
    expect((preview() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCreate).toHaveBeenCalledTimes(1);
    await act(async () => done());
    expect(input.disabled).toBe(false);
  });

  it("a line that left the screen while it is being saved comes back locked: a second Enter makes no copy", async () => {
    let done = () => {};
    const onCreate = vi.fn(() => new Promise<void>((r) => (done = r)));
    const { input } = show({ onCreate });
    type(input, "tomorrow 7pm gym");
    fireEvent.keyDown(input, { key: "Enter" });
    cleanup();
    const back = show({ onCreate }).input;
    expect(back.value).toBe("tomorrow 7pm gym");
    expect(back.disabled).toBe(true);
    fireEvent.keyDown(back, { key: "Enter" });
    expect(onCreate).toHaveBeenCalledTimes(1);
    await act(async () => done());
    expect(back.value).toBe("");
    expect(back.disabled).toBe(false);
  });

  it("Esc clears the line, the message and leaves the field; other keys don't", async () => {
    const { input, ref } = show();
    act(() => ref.current?.focus());
    expect(document.activeElement).toBe(input);
    type(input, "tomorrow 7pm");
    fireEvent.keyDown(input, { key: "a" });
    expect(input.value).toBe("tomorrow 7pm");
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("Add a title");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    expect(screen.queryByText("Add a title")).toBeNull();
    expect(document.activeElement).not.toBe(input);
  });
});

describe("quick add details", () => {
  it("the widget and the popup look of the line, no spell check", () => {
    const { input } = show({ variant: "widget" });
    expect(input.closest("div")?.className).toContain("widget");
    expect(input.closest("div")?.className).not.toContain("popup");
    expect(input.getAttribute("spellcheck")).toBe("false");
    cleanup();
    const popup = show({ variant: "popup" });
    expect(popup.input.closest("div")?.className).toContain("popup");
    expect(popup.input.closest("div")?.className).not.toContain("widget");
    cleanup();
    const main = show();
    expect(main.input.closest("div")?.className).not.toMatch(/widget|popup/);
  });

  it("only Enter adds; Enter is kept from the page, other keys are not", async () => {
    const { input, onCreate } = show();
    type(input, "tomorrow 7pm gym");
    expect(fireEvent.keyDown(input, { key: "a" })).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
  });

  it("a wrong time replaces the preview with the message", async () => {
    const { input } = show();
    type(input, "tomorrow 9:75 meeting");
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText("Check the date and time");
    expect(preview()).toBeNull();
  });
});

describe("a setting changed while the line is typed or saved", () => {
  afterEach(() => {
    localStorage.clear();
    setFormat({ weekStart: "system", timeFormat: "system" });
  });

  it("keeps the typed text and writes the hint in the new format and language", () => {
    const { input } = show({ variant: "widget" });
    type(input, "Call tomorrow 15:00");
    saveFormatSetting({ timeFormat: "24h" });
    expect(preview()?.textContent).toContain("15:00–16:00");
    saveFormatSetting({ timeFormat: "12h" });
    expect(preview()?.textContent).toMatch(/3:00–4:00\sPM/);
    saveLangSetting("de");
    expect(input.value).toBe("Call tomorrow 15:00");
    expect(preview()?.textContent).toContain(t.quick.keys);
    expect(input.placeholder).toBe(t.quick.widgetPlaceholder);
  });

  it("is sent once, and a failure that comes after the change is shown in the new language, the text stays", async () => {
    let fail = () => {};
    const onCreate = vi.fn(() => new Promise<void>((_, reject) => (fail = () => reject({ kind: "network", message: t.errors.network }))));
    const { input } = show({ onCreate });
    type(input, "Call tomorrow 15:00");
    fireEvent.keyDown(input, { key: "Enter" });
    saveLangSetting("de");
    expect(input.disabled).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    await act(async () => fail());
    expect(onCreate).toHaveBeenCalledOnce();
    expect(screen.getByText(t.errors.network)).toBeTruthy();
    expect(input.value).toBe("Call tomorrow 15:00");
    expect(input.disabled).toBe(false);
  });

  it("an error written in the old language goes with it", () => {
    const { input } = show({ calendars: [] });
    type(input, "Call tomorrow 15:00");
    fireEvent.keyDown(input, { key: "Enter" });
    const old = t.errors.noWritableCalendar;
    expect(screen.getByText(old)).toBeTruthy();
    saveFormatSetting({ weekStart: "monday" });
    expect(screen.getByText(old)).toBeTruthy();
    saveLangSetting("de");
    expect(screen.queryByText(old)).toBeNull();
    saveLangSetting("en");
    expect(screen.queryByText(old)).toBeNull();
  });
});

describe("the same line sent again after Google did not answer", () => {
  const creation = { id: "abc12", calendarId: "me", tried: [{ summary: '"Call"' }] };
  const lost = { kind: "network", message: "offline", draft: { creation } };
  const enter = async (input: HTMLInputElement, ctrlKey = false) => act(async () => void fireEvent.keyDown(input, { key: "Enter", ctrlKey }));
  const creations = (onCreate: unknown) => vi.mocked(onCreate as (d: EventDraft) => void).mock.calls.map(([d]) => d.creation);
  const sentOnce = async (...answers: unknown[]) => {
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    for (const answer of answers) onCreate.mockRejectedValueOnce(answer);
    const shown = show({ onCreate });
    type(shown.input, "Call tomorrow 15:00");
    await enter(shown.input);
    return shown;
  };

  it("is the same event, as long as it takes", async () => {
    const { input, onCreate } = await sentOnce(lost, { kind: "google", status: 403, message: "no" });
    await enter(input);
    await enter(input);
    expect(creations(onCreate)).toEqual([undefined, creation, creation]);
  });

  it("is at the time it was first sent with, when that was counted from now", async () => {
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    onCreate.mockRejectedValueOnce(lost);
    const { input } = show({ onCreate });
    type(input, "call in 30 min");
    vi.setSystemTime(new Date(2026, 10, 4, 18, 10));
    await enter(input);
    vi.setSystemTime(new Date(2026, 10, 4, 18, 25));
    await enter(input);
    expect(onCreate.mock.calls.map(([d]) => d.startTime)).toEqual(["18:40", "18:40"]);
  });

  it("is on the same day and in the same calendar, though its words mean another one by now", async () => {
    const now = new Date(2027, 0, 3, 10, 59);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    onCreate.mockRejectedValueOnce(lost);
    const [me, other] = [{ id: "me", name: "Me" }, { id: "other", name: "Other" }];
    const { input } = show({ onCreate, calendars: [me, other] });
    type(input, "11:00 Lunch");
    await enter(input);
    cleanup();
    vi.setSystemTime(new Date(2027, 0, 3, 11, 2));
    await enter(show({ onCreate, calendars: [other, me] }).input);
    vi.useRealTimers();
    const [first, second] = onCreate.mock.calls.map(([d]) => [d.startDate, d.startTime, d.calendarId]);
    expect(first).toEqual(["2027-01-03", "11:00", "me"]);
    expect(second).toEqual(first);
  });

  it("shows the day and the calendar it is sent with, when a change of the language has taken the error away", async () => {
    vi.setSystemTime(new Date(2027, 0, 3, 10, 59));
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    onCreate.mockRejectedValueOnce(lost).mockRejectedValueOnce({ kind: "google", status: 403, message: "no" });
    const [me, other] = [{ id: "me", name: "Me" }, { id: "other", name: "Other" }];
    const { input } = show({ onCreate, calendars: [me, other] });
    type(input, "11:00 Lunch");
    await enter(input);
    cleanup();
    vi.setSystemTime(new Date(2027, 0, 3, 11, 2));
    show({ onCreate, calendars: [other, me] });
    saveLangSetting("de");
    expect(preview()?.textContent).toContain("3. Januar");
    expect(preview()?.textContent).toContain("Me");
    expect(preview()?.textContent).not.toContain("Other");
    await act(async () => void fireEvent.click(preview() as HTMLElement));
    const shown = { title: "Lunch", startDate: "2027-01-03", startTime: "11:00", calendarId: "me", creation };
    expect(onCreate.mock.calls[1][0]).toMatchObject(shown);
    // refused now, and the first one may still be there
    await enter(screen.getByRole("textbox"));
    expect(onCreate.mock.calls[2][0]).toMatchObject(shown);
    localStorage.clear();
  });

  it("an all-day event stays on its day when Windows is in another zone by then", async () => {
    const zone = process.env.TZ;
    onTestFinished(() => void (zone === undefined ? delete process.env.TZ : (process.env.TZ = zone)));
    process.env.TZ = "Europe/Warsaw";
    vi.setSystemTime(new Date(2027, 0, 2, 12, 0));
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    onCreate.mockRejectedValueOnce(lost);
    const { input } = show({ onCreate });
    type(input, "Holiday tomorrow");
    await enter(input);
    cleanup();
    process.env.TZ = "America/Los_Angeles";
    const again = show({ onCreate }).input;
    saveLangSetting("de");
    expect(preview()?.textContent).toContain("3. Januar · ganztägig");
    await enter(again);
    localStorage.clear();
    const [first, second] = onCreate.mock.calls.map(([d]) => [d.allDay, d.startDate, d.endDate]);
    expect(first).toEqual([true, "2027-01-03", "2027-01-03"]);
    expect(second).toEqual(first);
  });

  it("goes to another account as a new event once its own was taken off, and not because its sign-in expired", async () => {
    onTestFinished(() => setCurrent(null));
    const signedIn = (...emails: string[]) => setCurrent({ clientSource: "file", accounts: emails.map((email) => ({ email, signedIn: email !== "a@x", features: [] })) });
    const [a, b] = ["a@x", "b@x"].map((email) => ({ id: calendarRef(email, "primary"), name: email }));
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    onCreate.mockRejectedValue(lost);
    signedIn("a@x", "b@x");
    const { input } = show({ onCreate, calendars: [a, b] });
    type(input, "Call tomorrow 15:00");
    await enter(input);
    cleanup();
    await enter(show({ onCreate, calendars: [b] }).input);
    cleanup();
    signedIn("b@x");
    await enter(show({ onCreate, calendars: [b] }).input);
    expect(onCreate.mock.calls.map(([d]) => [d.calendarId, d.creation])).toEqual([[a.id, undefined], [a.id, creation], [b.id, undefined]]);
  });

  it("is read anew after a refusal: nothing was made, so 11:00 is the next one", async () => {
    vi.setSystemTime(new Date(2027, 0, 3, 10, 59));
    const onCreate = vi.fn(async (_d: EventDraft) => {});
    onCreate.mockRejectedValueOnce({ kind: "google", status: 403, message: "no" });
    const { input } = show({ onCreate });
    type(input, "11:00 Lunch");
    await enter(input);
    cleanup();
    vi.setSystemTime(new Date(2027, 0, 3, 11, 2));
    await enter(show({ onCreate }).input);
    expect(onCreate.mock.calls.map(([d]) => d.startDate)).toEqual(["2027-01-03", "2027-01-04"]);
  });

  it("stays the same event in the full form", async () => {
    const { input, onExpand } = await sentOnce(lost);
    await enter(input, true);
    expect(onExpand).toHaveBeenCalledWith(expect.objectContaining({ title: "Call", creation }));
  });

  it("a changed line is another event: the first one is not written over", async () => {
    const { input, onCreate } = await sentOnce(lost);
    type(input, "Lunch tomorrow 13:00");
    await enter(input);
    expect(creations(onCreate)).toEqual([undefined, undefined]);
  });

  it.each([
    ["saved", (input: HTMLInputElement) => enter(input)],
    ["opened in the form", (input: HTMLInputElement) => enter(input, true)],
    ["cleared", async (input: HTMLInputElement) => void fireEvent.keyDown(input, { key: "Escape" })],
    ["cleared by hand", async (input: HTMLInputElement) => void type(input, "")],
  ])("the same words typed after the first event was %s are a new event", async (_, finish) => {
    const { input, onCreate } = await sentOnce(lost);
    await finish(input);
    expect(input.value).toBe("");
    type(input, "Call tomorrow 15:00");
    await enter(input);
    expect(creations(onCreate).at(-1)).toBeUndefined();
  });
});
