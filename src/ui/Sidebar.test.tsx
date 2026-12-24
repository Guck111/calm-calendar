// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { allSettled, createWatch, type Scope } from "effector";
import { Provider } from "effector-react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  $authError,
  $calendarAccessFocused,
  accessRequested,
  cancelSignInFx,
  copySignInLinkFx,
  fetchStatusFx,
  signInCancelClicked,
  signInFx,
  signInClicked,
  signInReopenClicked,
  signOutClicked,
} from "@/model/auth";
import { $calendarsWithVisibility, $failedAccounts } from "@/model/calendars";
import { connectionChanged } from "@/model/connection";
import { $weekNumbers } from "@/model/display";
import { $draft } from "@/model/editor";
import { $tier } from "@/model/license";
import { quickCreateFx, quickFocusRequested } from "@/model/quick";
import { $sidebarMode, narrowChanged, sidebarToggled, tasksPanelRequested } from "@/model/sidebar";
import { $lastSynced } from "@/model/sync";
import { $updateVersion } from "@/model/update";
import { soundPlayed } from "@/model/ui-sound";
import { $cursor, $now, $today, dateSelected, viewChanged } from "@/model/view";
import type { Account, Calendar } from "@/shared/api/types";
import { onLocaleChange, saveLangSetting, setLang } from "@/shared/i18n";
import { formatTime } from "@/shared/lib/date";
import { CALENDARS, ME, MINE, WORK, appScope, calendar, renderIn } from "./app-scope.test-utils";
import { GiveAccess } from "./GiveAccess";
import { isCovered, openLayer, topWindow } from "./layers";
import { Sidebar } from "./Sidebar";
import { SignInActions } from "./SignInActions";
import "@/model/tasks-reading";
import "@/model/tasks-shared";

// jsdom has no matchMedia; the panel's model asks it whether the window is narrow when it loads
vi.hoisted(() => {
  window.matchMedia ??= ((media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} })) as never;
});

// jsdom has no layout and no scrolling
Element.prototype.scrollIntoView = () => {};

// Wednesday, November 11, 2026, 12:00; in English the week starts on Sunday
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 11, 12, 0));
  setLang("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLang("ru");
});

type Setup = {
  accounts?: Account[];
  calendars?: Calendar[];
  values?: [unknown, unknown][];
  handlers?: [unknown, unknown][];
  narrow?: boolean;
  view?: "day" | "week" | "month" | "agenda";
  ui?: ReactNode;
};

const show = async ({ accounts, calendars, values = [], handlers = [], narrow = false, view = "week", ui = <Sidebar /> }: Setup = {}) => {
  const scope: Scope = await appScope({
    calendars,
    values: [[$now, new Date(2026, 10, 11, 12)], [$today, new Date(2026, 10, 11)], ...values],
    handlers,
  });
  if (accounts) {
    const { $status } = await import("@/model/auth");
    await allSettled($status, { scope, params: { clientSource: "build", accounts } });
  }
  await allSettled(viewChanged, { scope, params: view });
  await allSettled(dateSelected, { scope, params: new Date(2026, 10, 11) });
  if (narrow) await allSettled(narrowChanged, { scope, params: true });
  const rendered = renderIn(scope, ui);
  return { scope, container: rendered.container, rerender: rendered.rerender };
};

const watch = (scope: Scope, unit: Parameters<typeof createWatch>[0]["unit"]) => {
  const fn = vi.fn();
  createWatch({ unit, scope, fn });
  return fn;
};

const mini = () => screen.getByText("November 2026").closest("section") as HTMLElement;
const day = (n: number) =>
  within(mini())
    .getAllByRole("button", { name: new RegExp(`^\\w+, \\w+ ${n}, 2026(, Today)?$`) })
    .find((b) => !b.className.includes("outside")) as HTMLElement;

describe("the panel", () => {
  it("opens with the brand and the free license tier, EMBER", async () => {
    await show();
    const brand = screen.getByText("Calm Calendar");
    expect(brand.nextElementSibling?.textContent).toBe("EMBER");
  });

  it("the badge shows the tier the license holds", async () => {
    await show({ values: [[$tier, "pro"]] });
    expect(screen.getByText("Calm Calendar").nextElementSibling?.textContent).toBe("PRO");
  });

  it("Create opens a new event", async () => {
    const { scope } = await show();
    const create = screen.getByRole("button", { name: /Create/ });
    expect(create.title).toBe("New event");
    fireEvent.click(create);
    expect(scope.getState($draft)).toMatchObject({ title: "", calendarId: MINE });
  });

  it("in a wide window it stands beside the calendar; its button hides it", async () => {
    const { scope, container } = await show();
    const aside = container.querySelector("aside") as HTMLElement;
    expect(aside.className).not.toContain("hidden");
    expect(aside.className).not.toContain("over");
    expect(container.querySelector("[class*=scrim]")).toBeNull();
    await act(() => allSettled(sidebarToggled, { scope }));
    expect(aside.className).toContain("hidden");
  });

  it("in a narrow window it is pulled out over the calendar; Esc or a click beside it closes it", async () => {
    const { scope, container } = await show({ narrow: true });
    const aside = container.querySelector("aside") as HTMLElement;
    expect(aside.className).toContain("hidden");
    await act(() => allSettled(sidebarToggled, { scope }));
    expect(aside.className).toContain("over");
    expect(aside.className).not.toContain("hidden");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(aside.className).not.toContain("hidden");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(aside.className).toContain("hidden");
    await act(() => allSettled(sidebarToggled, { scope }));
    fireEvent.mouseDown(container.querySelector("[class*=scrim]") as HTMLElement);
    expect(aside.className).toContain("hidden");
    expect(container.querySelector("[class*=scrim]")).toBeNull();
  });

  it("Esc in the question about the update closes only the question, not the pulled-out panel", async () => {
    const { scope, container } = await show({ narrow: true, values: [[$updateVersion, "0.20.0"]] });
    const aside = container.querySelector("aside") as HTMLElement;
    await act(() => allSettled(sidebarToggled, { scope }));
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(aside.className).not.toContain("hidden");
  });

  it("pulled out it covers the calendar, and stays under a form that was open before", async () => {
    const { scope, container } = await show({ narrow: true });
    const form = document.body.appendChild(document.createElement("div"));
    const close = openLayer(form, () => {});
    await act(() => allSettled(sidebarToggled, { scope }));
    expect(topWindow()).toBe(form);
    close();
    expect(topWindow()).toBe(container.querySelector("aside"));
    form.remove();
  });

  it("Esc does nothing to a panel standing beside the calendar", async () => {
    const { container } = await show();
    expect(isCovered()).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
    expect((container.querySelector("aside") as HTMLElement).className).not.toContain("hidden");
  });
});

describe("the mini month", () => {
  it("shows the month with its weekdays; today and the current week are marked", async () => {
    await show();
    expect(within(mini()).getAllByText(/^[SMTWF]$/)).toHaveLength(7);
    expect(day(11).className).toContain("today");
    expect(day(12).className).not.toContain("today");
    expect(day(8).className).toContain("inRange");
    expect(day(14).className).toContain("inRange");
    expect(day(15).className).not.toContain("inRange");
    expect(day(7).className).not.toContain("inRange");
    const outside = within(mini()).getAllByRole("button", { name: /^\w+, \w+ 1, 2026$/ });
    expect(outside.map((b) => b.className.includes("outside"))).toEqual([false, true]);
  });

  it("the range is one strip per week row, closed at its first and last day", async () => {
    await show();
    expect(day(8).className).toMatch(/rangeStart/);
    expect(day(8).className).not.toMatch(/rangeEnd/);
    expect(day(14).className).toMatch(/rangeEnd/);
    expect(day(14).className).not.toMatch(/rangeStart/);
    expect(day(11).className).not.toMatch(/rangeStart|rangeEnd/);
  });

  it("in the day view the chosen day is a ringed cell, no strip; today keeps only its chip", async () => {
    const { scope } = await show({ view: "day" });
    expect(day(11).className).not.toMatch(/inRange|picked/);
    await act(() => allSettled(dateSelected, { scope, params: new Date(2026, 10, 12) }));
    expect(day(12).className).toMatch(/picked/);
    expect(day(12).className).not.toMatch(/inRange/);
    expect(day(11).className).not.toMatch(/picked/);
    expect(day(13).className).not.toMatch(/picked/);
  });

  it("outside the day view no day is a ringed cell", async () => {
    const { scope } = await show();
    await act(() => allSettled(dateSelected, { scope, params: new Date(2026, 10, 12) }));
    expect(day(12).className).not.toMatch(/picked/);
  });

  it("a range longer than a week is closed at the end of each row and opens again on the next", async () => {
    await show({ view: "agenda" });
    expect(day(11).className).toMatch(/rangeStart/);
    expect(day(14).className).toMatch(/rangeEnd/);
    expect(day(15).className).toMatch(/rangeStart/);
    expect(day(15).className).not.toMatch(/rangeEnd/);
    expect(day(18).className).not.toMatch(/rangeStart|rangeEnd/);
  });

  it("the month view marks no range", async () => {
    await show({ view: "month" });
    expect(day(11).className).not.toContain("inRange");
  });

  it("a day click goes to it", async () => {
    const { scope } = await show();
    fireEvent.click(day(20));
    expect(scope.getState($cursor)).toEqual(new Date(2026, 10, 20));
  });

  it("pages by itself and catches up when the main view goes to another month", async () => {
    const { scope } = await show();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("December 2026")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("October 2026")).toBeTruthy();
    await act(() => allSettled(dateSelected, { scope, params: new Date(2027, 0, 5) }));
    expect(screen.getByText("January 2027")).toBeTruthy();
  });

  it("week numbers in front of each week, when turned on", async () => {
    await show({ values: [[$weekNumbers, true]] });
    const numbers = [...mini().querySelectorAll<HTMLElement>("[class*=weekNo]")];
    expect(numbers.map((n) => n.textContent)).toEqual(["45", "46", "47", "48", "49", "50"]);
    expect(numbers[0].title).toBe("Week 45");
    expect(mini().querySelector("[class*=withWeeks]")).not.toBeNull();
  });

  it("no week numbers when off", async () => {
    await show();
    expect(mini().querySelector("[class*=weekNo]")).toBeNull();
    expect(mini().querySelector("[class*=withWeeks]")).toBeNull();
  });
});

describe("calendars", () => {
  const holiday = calendar(`${ME}\u0000pl#holiday`, { name: "Holidays in Poland", holiday: true, accessRole: "reader", color: "#00ff00" });
  const feed = calendar("feed\u0000f1", { name: "Matches", feed: true, accessRole: "reader" });

  it("each account is a group with its calendars and Sign out; holidays and subscriptions have their own", async () => {
    await show({ accounts: [{ email: ME, signedIn: true, features: [] }, { email: WORK, signedIn: true, features: [] }], calendars: [...CALENDARS, holiday, feed] });
    const mine = screen.getByRole("group", { name: ME });
    expect(within(mine).getAllByRole("checkbox").map((c) => c.closest("label")?.title)).toEqual(["Personal", "Team", "Shared"]);
    expect(within(screen.getByRole("group", { name: WORK })).getAllByRole("checkbox")).toHaveLength(1);
    expect(within(screen.getByRole("group", { name: "Holidays" })).getByText("Holidays in Poland")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Subscriptions" })).getByText("Matches")).toBeTruthy();
  });

  it("without holidays or subscriptions there are no such groups", async () => {
    await show();
    expect(screen.queryByRole("group", { name: "Holidays" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Subscriptions" })).toBeNull();
  });

  it("a calendar is hidden and shown again by its box; its color, glow and name follow", async () => {
    const { scope } = await show({ calendars: [calendar(MINE, { name: "Personal", color: "#ff0000" })] });
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    const swatch = box.nextElementSibling as HTMLElement;
    const row = box.closest("label") as HTMLElement;
    expect(box.checked).toBe(true);
    expect(row.className).not.toMatch(/off/);
    expect(box.style.accentColor).toBe("rgb(255, 0, 0)");
    expect(swatch.style.backgroundColor).toBe("rgb(255, 0, 0)");
    expect(swatch.className).toMatch(/lit/);
    fireEvent.click(box);
    expect(scope.getState($calendarsWithVisibility)[0].visible).toBe(false);
    expect(box.checked).toBe(false);
    expect(swatch.style.backgroundColor).toBe("transparent");
    expect(swatch.style.borderColor).toBe("rgb(255, 0, 0)");
    expect(swatch.className).not.toMatch(/lit/);
    expect(row.className).toMatch(/off/);
  });

  it("an account whose sign-in Google no longer accepts offers to sign in again", async () => {
    let finish = () => {};
    const { scope } = await show({
      accounts: [{ email: ME, signedIn: false, features: [] }],
      handlers: [[signInFx, () => new Promise<string>((r) => (finish = () => r(ME)))]],
    });
    const group = screen.getByRole("group", { name: ME });
    expect(within(group).queryByRole("checkbox")).toBeNull();
    expect(within(group).getByText(/Sign-in expired\./)).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "Sign in again" }));
    await waitFor(() => expect((within(group).getByRole("button", { name: "Sign in again" }) as HTMLButtonElement).disabled).toBe(true));
    await act(async () => finish());
    expect(scope).toBeTruthy();
  });
});

describe("signing out", () => {
  it("Sign out asks once more; the second click signs that account out", async () => {
    const { scope } = await show();
    const out = watch(scope, signOutClicked);
    const button = screen.getByRole("button", { name: "Sign out" });
    expect(button.title).toBe(`Sign out of ${ME}`);
    fireEvent.click(button);
    expect(button.textContent).toBe("Sign out?");
    expect(button.className).toContain("asking");
    expect(out).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(out).toHaveBeenCalledWith(ME);
  });

  it("Enter held down asks and does not answer; Space, which presses when it goes up, is left alone", async () => {
    await show();
    const button = screen.getByRole("button", { name: "Sign out" });
    expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(button, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button, { key: " ", repeat: true })).toBe(true);
  });

  it("the question goes away when the focus leaves, on Esc, or after five seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 11, 12, 0));
    await show();
    const button = screen.getByRole("button", { name: "Sign out" });
    fireEvent.click(button);
    fireEvent.blur(button);
    expect(button.textContent).toBe("Sign out");
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "a" });
    expect(button.textContent).toBe("Sign out?");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(button.textContent).toBe("Sign out");
    fireEvent.click(button);
    act(() => void vi.advanceTimersByTime(4999));
    expect(button.textContent).toBe("Sign out?");
    act(() => void vi.advanceTimersByTime(1));
    expect(button.textContent).toBe("Sign out");
    expect(button.className).not.toContain("asking");
  });
});

describe("adding an account", () => {
  it("Add account signs in; while waiting it says where to finish and offers a way out", async () => {
    let finish = () => {};
    const { scope } = await show({ handlers: [[signInFx, () => new Promise<string>((r) => (finish = () => r(ME)))]] });
    const reopen = watch(scope, signInReopenClicked);
    const cancel = watch(scope, signInCancelClicked);
    expect(screen.queryByRole("button", { name: "Open the sign-in page again" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
    const waiting = await screen.findByRole("button", { name: /Finish signing in in your browser/ });
    expect((waiting as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open the sign-in page again" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(reopen).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(screen.getByRole("button", { name: /Add account/ })).toBeTruthy();
  });

  it("while waiting the sign-in link can be copied; only how it went is announced, for two seconds after each click", async () => {
    let copied: boolean | "broken" = true;
    const copyHandler = async () => {
      if (copied === "broken") throw { kind: "other", message: "no bridge" };
      return copied;
    };
    await show({ handlers: [[signInFx, () => new Promise<string>(() => {})], [copySignInLinkFx, copyHandler]] });
    fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
    const hint = "If the sign-in page did not open, paste the link into any browser on this computer.";
    const line = await screen.findByText(hint);
    const announced = () => line.querySelector("[aria-live=polite]")?.textContent;
    expect(announced()).toBe("");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const copy = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy the sign-in link" })));

    await copy();
    expect(announced()).toBe("Link copied");
    expect(screen.queryByText(hint)).toBeNull();
    await act(async () => vi.advanceTimersByTime(1500));
    await copy();
    await act(async () => vi.advanceTimersByTime(1500));
    expect(announced()).toBe("Link copied");
    await act(async () => vi.advanceTimersByTime(500));
    expect(announced()).toBe("");
    expect(screen.getByText(hint)).toBeTruthy();

    copied = false;
    await copy();
    expect(announced()).toBe("Could not copy the link");

    await act(async () => vi.advanceTimersByTime(2000));
    copied = "broken";
    await copy();
    expect(announced()).toBe("Could not copy the link");
  });

  it("how the copying went is said in the language of the moment", async () => {
    const { scope, rerender } = await show({ handlers: [[signInFx, () => new Promise<string>(() => {})], [copySignInLinkFx, async () => true]] });
    const stop = onLocaleChange(() => act(() => rerender(<Provider value={scope}><Sidebar /></Provider>)));
    fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
    await act(async () => fireEvent.click(await screen.findByRole("button", { name: "Copy the sign-in link" })));
    expect(screen.getByText("Link copied")).toBeTruthy();
    saveLangSetting("de");
    expect(screen.queryByText("Link copied")).toBeNull();
    expect(screen.getByText("Link kopiert")).toBeTruthy();
    stop();
    localStorage.clear();
  });

  it("a second click with the same outcome is announced again: the live line gets new text, not the same text kept", async () => {
    let copied = true;
    await show({ handlers: [[signInFx, () => new Promise<string>(() => {})], [copySignInLinkFx, async () => copied]] });
    fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
    const line = await screen.findByText("If the sign-in page did not open, paste the link into any browser on this computer.");
    const live = line.querySelector("[aria-live=polite]")!;
    const copy = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy the sign-in link" })));

    for (const outcome of [true, false]) {
      copied = outcome;
      await copy();
      const said = live.firstChild;
      await copy();
      expect(live.textContent).toBe(outcome ? "Link copied" : "Could not copy the link");
      expect(live.firstChild).not.toBe(said);
      expect(live.childNodes).toHaveLength(1);
    }
  });

  it("a copy that comes too late, when the sign-in already ended, says nothing", async () => {
    await show({ handlers: [[signInFx, () => new Promise<string>(() => {})], [copySignInLinkFx, async () => null]] });
    fireEvent.click(screen.getByRole("button", { name: /Add account/ }));
    const hint = "If the sign-in page did not open, paste the link into any browser on this computer.";
    const line = await screen.findByText(hint);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy the sign-in link" })));
    expect(line.querySelector("[aria-live=polite]")?.textContent).toBe("");
    expect(screen.getByText(hint)).toBeTruthy();
  });

  it("calendar boxes not ticked: says what to tick in place of an error line and Add account; Try again signs in again", async () => {
    const message = "Calendar access was not granted";
    const signIn = vi.fn(async () => WORK).mockRejectedValueOnce({ kind: "missing_scope", message });
    await show({ handlers: [[signInFx, signIn]] });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Add account/ })));
    expect(screen.getByRole("heading", { name: "Calendar access not granted" })).toBeTruthy();
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByRole("button", { name: /Add account/ })).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("heading", { name: "Calendar access not granted" })).toBeNull();
    expect(screen.getByRole("button", { name: /Add account/ })).toBeTruthy();
  });

  it("calendar boxes unticked while giving access to one account: the screen is in its block, not under Add account", async () => {
    const message = "Calendar access was not granted";
    const { scope } = await show({ handlers: [[signInFx, async () => Promise.reject({ kind: "missing_scope", message })]] });
    const block = renderIn(scope, <GiveAccess account={ME} feature="tasks" />);
    await act(async () => void (await allSettled(accessRequested, { scope, params: { account: ME, feature: "tasks" } })));
    expect(screen.getAllByRole("heading", { name: "Calendar access not granted" })).toHaveLength(1);
    expect(within(block.container).getByRole("heading", { name: "Calendar access not granted" })).toBeTruthy();
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.getByRole("button", { name: /Add account/ })).toBeTruthy();
  });

  it("the button the keyboard was on goes away or is disabled while waiting: the focus goes to the first way out", async () => {
    const waiting = () => new Promise<string>(() => {});
    const signIn = vi.fn(waiting).mockRejectedValueOnce({ kind: "missing_scope", message: "Calendar access was not granted" });
    await show({ handlers: [[signInFx, signIn]] });
    const reopen = () => screen.getByRole("button", { name: "Open the sign-in page again" });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Add account/ })));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(document.activeElement).toBe(reopen());

    cleanup();
    await show({ handlers: [[signInFx, waiting]] });
    const add = screen.getByRole("button", { name: /Add account/ });
    add.focus();
    await act(async () => void fireEvent.click(add));
    expect(document.activeElement).toBe(reopen());
  });

  it("a sign-in asked for in a Give access block keeps the focus in that block, also after Try again", async () => {
    const waiting = () => new Promise<string>(() => {});
    const editor = (
      <>
        <Sidebar />
        <div role="dialog" aria-modal="true">
          <GiveAccess account={ME} feature="drive" />
        </div>
      </>
    );
    const reopenInEditor = () => within(screen.getByRole("dialog")).getByRole("button", { name: "Open the sign-in page again" });
    await show({ handlers: [[signInFx, waiting]], ui: editor });
    const give = screen.getByRole("button", { name: "Give access" });
    give.focus();
    await act(async () => void fireEvent.click(give));
    expect(document.activeElement).toBe(reopenInEditor());

    cleanup();
    const signIn = vi.fn(waiting).mockRejectedValueOnce({ kind: "missing_scope", message: "Calendar access was not granted" });
    await show({ handlers: [[signInFx, signIn]], ui: editor });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Give access" })));
    await act(async () => void fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Try again" })));
    expect(document.activeElement).toBe(reopenInEditor());
  });

  it("Add account keeps the focus under it when a Give access block stands earlier on the screen", async () => {
    await show({
      handlers: [[signInFx, () => new Promise<string>(() => {})]],
      ui: (
        <>
          <section aria-label="Tasks">
            <GiveAccess account={ME} feature="tasks" />
          </section>
          <Sidebar />
        </>
      ),
    });
    const add = screen.getByRole("button", { name: /Add account/ });
    add.focus();
    await act(async () => void fireEvent.click(add));
    expect(document.activeElement).toBe(screen.getAllByRole("button", { name: "Open the sign-in page again" })[1]);
  });

  it("Try again under Add account after the block that asked is gone takes the focus there", async () => {
    const signIn = vi
      .fn(() => new Promise<string>(() => {}))
      .mockRejectedValueOnce({ kind: "missing_scope", message: "Calendar access was not granted" });
    const { scope } = await show({ handlers: [[signInFx, signIn]] });
    const block = renderIn(scope, <GiveAccess account={ME} feature="drive" />);
    await act(async () => void (await allSettled(accessRequested, { scope, params: { account: ME, feature: "drive" } })));
    block.unmount();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open the sign-in page again" }));
  });

  it("Cancel gives the focus back to Add account, which the keyboard was on", async () => {
    let end = (_e: unknown) => {};
    const signIn = () => new Promise<string>((_, reject) => (end = reject));
    await show({ handlers: [[signInFx, signIn], [cancelSignInFx, async () => {}]] });
    const add = screen.getByRole("button", { name: /Add account/ });
    add.focus();
    await act(async () => void fireEvent.click(add));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    await act(async () => end({ kind: "cancelled", message: "cancelled" }));
    expect(screen.queryByRole("button", { name: "Open the sign-in page again" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Add account/ }));
  });

  it("Cancel gives the focus back to Sign in again of an expired account, not to Add account", async () => {
    let end = (_e: unknown) => {};
    const expired = [{ email: ME, signedIn: false, features: [] }];
    await show({
      accounts: expired,
      handlers: [
        [signInFx, () => new Promise<string>((_, reject) => (end = reject))],
        [fetchStatusFx, async () => ({ clientSource: "build", accounts: expired })],
      ],
    });
    const again = within(screen.getByRole("group", { name: ME })).getByRole("button", { name: "Sign in again" });
    again.focus();
    await act(async () => void fireEvent.click(again));
    await act(async () => end({ kind: "cancelled", message: "cancelled" }));
    expect(document.activeElement).toBe(again);
  });

  it("the sign-in that Try again started gives the focus back to Add account when it ends", async () => {
    let end = (_e: unknown) => {};
    const missing = { kind: "missing_scope", message: "Calendar access was not granted" };
    const signIn = vi.fn(() => new Promise<string>((_, reject) => (end = reject))).mockRejectedValueOnce(missing);
    await show({ handlers: [[signInFx, signIn]] });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Add account/ })));
    screen.getByRole("button", { name: "Try again" }).focus();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    await act(async () => end({ kind: "cancelled", message: "cancelled" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Add account/ }));
  });

  it("the cross of the calendar access screen gives the focus to Add account, which comes back", async () => {
    const missing = { kind: "missing_scope", message: "Calendar access was not granted" };
    await show({ handlers: [[signInFx, async () => Promise.reject(missing)]] });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Add account/ })));
    screen.getByRole("button", { name: "Close" }).focus();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Close" })));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Add account/ }));
  });

  it("a sign-in that ends gives the focus back to Add account, unless the keyboard moved on meanwhile", async () => {
    let finish = () => {};
    const signIn = () => new Promise<string>((resolve) => (finish = () => resolve(ME)));
    await show({ handlers: [[signInFx, signIn]] });
    const add = screen.getByRole("button", { name: /Add account/ });
    add.focus();
    await act(async () => void fireEvent.click(add));
    await act(async () => finish());
    expect(document.activeElement).toBe(add);

    await act(async () => void fireEvent.click(add));
    const search = document.body.appendChild(document.createElement("input"));
    search.focus();
    await act(async () => finish());
    expect(document.activeElement).toBe(search);
    search.remove();
  });

  it("the calendar access screen in a hidden panel waits to take the focus until the panel shows", async () => {
    const missing = { kind: "missing_scope", message: "Calendar access was not granted" };
    const { scope } = await show({ narrow: true, handlers: [[signInFx, async () => Promise.reject(missing)]] });
    await act(async () => void (await allSettled(signInClicked, { scope })));
    expect(document.activeElement).toBe(document.body);
    expect(scope.getState($calendarAccessFocused)).toBe(false);
    await act(() => allSettled(sidebarToggled, { scope }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
  });

  it("the calendar access screen in a Tasks block of a hidden panel waits to take the focus until the panel shows", async () => {
    const missing = { kind: "missing_scope", message: "Calendar access was not granted" };
    const { scope } = await show({
      narrow: true,
      values: [[$sidebarMode, "tasks"]],
      handlers: [[signInFx, async () => Promise.reject(missing)]],
    });
    await act(async () => void (await allSettled(accessRequested, { scope, params: { account: ME, feature: "tasks" } })));
    expect(document.activeElement).toBe(document.body);
    expect(scope.getState($calendarAccessFocused)).toBe(false);
    await act(() => allSettled(sidebarToggled, { scope }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
  });

  it("a sign-in started while the keyboard is elsewhere leaves the focus there", async () => {
    const { scope } = await show({ handlers: [[signInFx, () => new Promise<string>(() => {})]] });
    const search = document.body.appendChild(document.createElement("input"));
    search.focus();
    await act(async () => void allSettled(signInClicked, { scope }));
    expect(screen.getByRole("button", { name: "Open the sign-in page again" })).toBeTruthy();
    expect(document.activeElement).toBe(search);
    search.remove();
  });

  it("the block that asked for access is gone: the screen moves under Add account, and Close brings the button back", async () => {
    const message = "Calendar access was not granted";
    const signIn = vi.fn(async (_hint: unknown) => Promise.reject({ kind: "missing_scope", message }));
    const { scope } = await show({ handlers: [[signInFx, signIn]] });
    const block = renderIn(scope, <GiveAccess account={ME} feature="drive" />);
    await act(async () => void (await allSettled(accessRequested, { scope, params: { account: ME, feature: "drive" } })));
    expect(screen.queryByRole("button", { name: /Add account/ })).toBeTruthy();
    block.unmount();
    expect(screen.getByRole("heading", { name: "Calendar access not granted" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add account/ })).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(signIn.mock.calls.map(([hint]) => hint)).toEqual([ME, ME]);

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Close" })));
    expect(screen.queryByRole("heading", { name: "Calendar access not granted" })).toBeNull();
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.getByRole("button", { name: /Add account/ })).toBeTruthy();
  });

  it("a sign-in error and the time of the last update are shown", async () => {
    // the events loaded with the panel's scope are the last update: now
    await show({ values: [[$authError, "Sign-in timed out"]] });
    expect(screen.getByRole("alert").textContent).toBe("Sign-in timed out");
    expect(screen.getByText(`Updated ${formatTime(new Date(2026, 10, 11, 12))}`)).toBeTruthy();
  });

  it("the dot before the last update is lit while the data is fresh", async () => {
    const { container } = await show();
    expect(container.querySelector("[class*=synced] [class*=fresh]")).not.toBeNull();
  });

  it("before the first update there is no update line", async () => {
    const { scope, container } = await show();
    await act(() => allSettled($lastSynced, { scope, params: null }));
    expect(container.querySelector("[class*=synced]")).toBeNull();
    expect(container.querySelector("[class*=status]")).toBeNull();
  });

  it("a newer version found puts Update in the line of the last update", async () => {
    await show({ values: [[$updateVersion, "0.20.0"]] });
    const line = screen.getByText(`Updated ${formatTime(new Date(2026, 10, 11, 12))}`).parentElement!;
    expect(within(line).getByRole("button", { name: "Update" })).toBeTruthy();
  });

  it("Update shows before the first update of the calendar too", async () => {
    const { scope } = await show({ values: [[$updateVersion, "0.20.0"]] });
    await act(() => allSettled($lastSynced, { scope, params: null }));
    expect(screen.getByRole("button", { name: "Update" })).toBeTruthy();
    expect(screen.queryByText(/^Updated/)).toBeNull();
  });

  it("offline the dot goes out", async () => {
    const { scope, container } = await show();
    await act(() => allSettled(connectionChanged, { scope, params: new Date(2026, 10, 11, 9).getTime() }));
    expect(container.querySelector("[class*=synced] [class*=dot]")).not.toBeNull();
    expect(container.querySelector("[class*=synced] [class*=fresh]")).toBeNull();
  });

  it("after a failed load the dot goes out", async () => {
    const { scope, container } = await show();
    await act(() => allSettled($failedAccounts, { scope, params: [WORK] }));
    expect(container.querySelector("[class*=synced] [class*=dot]")).not.toBeNull();
    expect(container.querySelector("[class*=synced] [class*=fresh]")).toBeNull();
  });

  it("no error, no error line", async () => {
    const { container } = await show();
    expect(container.querySelector("[class*=error]")).toBeNull();
  });
});

describe("quick add in the panel", () => {
  it("creates in the first writable calendar; Ctrl+Enter opens the form", async () => {
    const created = vi.fn(async () => {});
    const { scope } = await show({ handlers: [[quickCreateFx, created]] });
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    fireEvent.change(line, { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line, { key: "Enter" });
    await waitFor(() => expect(created).toHaveBeenCalledWith(expect.objectContaining({ calendarId: MINE, title: "Gym" })));
    fireEvent.change(line, { target: { value: "tomorrow 8pm swim" } });
    fireEvent.keyDown(line, { key: "Enter", ctrlKey: true });
    expect(scope.getState($draft)).toMatchObject({ title: "Swim", startTime: "20:00" });
  });

  it("a failed save shows why", async () => {
    await show({ handlers: [[quickCreateFx, async () => Promise.reject({ kind: "network", message: "No internet" })]] });
    const line = screen.getByRole("textbox", { name: "Quick add an event" });
    fireEvent.change(line, { target: { value: "tomorrow 7pm gym" } });
    fireEvent.keyDown(line, { key: "Enter" });
    expect(await screen.findByText("No internet")).toBeTruthy();
  });

  it("asked from elsewhere, the line takes the focus on the next frame", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => (fn(0), 0));
    await show();
    act(() => quickFocusRequested());
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Quick add an event" }));
  });

  it("once the panel is gone it no longer takes the focus", async () => {
    const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => (fn(0), 0));
    await show();
    cleanup();
    act(() => quickFocusRequested());
    expect(frame).not.toHaveBeenCalled();
  });
});

describe("small parts", () => {
  it("with week numbers the weekday row has a blank first cell", async () => {
    await show({ values: [[$weekNumbers, true]] });
    expect(mini().querySelectorAll("[class*=miniWeekday]")).toHaveLength(8);
    cleanup();
    await show();
    expect(mini().querySelectorAll("[class*=miniWeekday]")).toHaveLength(7);
  });

  it("the sign-in way out can stand in the middle", () => {
    const { container, rerender } = render(<SignInActions />);
    const [row, hint] = [...container.children] as HTMLElement[];
    expect([row.className, hint.className]).toEqual([expect.not.stringContaining("center"), expect.not.stringContaining("center")]);
    rerender(<SignInActions center />);
    expect(row.className).toMatch(/row\S* \S*center/);
    expect(hint.className).toMatch(/hint\S* \S*center/);
  });
});

describe("calendars or tasks", () => {
  const tab = (name: string) => screen.getByRole("tab", { name });
  const selected = () => ["Calendars", "Tasks"].map((n) => tab(n).getAttribute("aria-selected"));

  it("two tabs switch the list under the mini month, and the choice is remembered", async () => {
    await show();
    expect(screen.getByRole("tablist", { name: "Calendars, Tasks" })).toBeTruthy();
    expect(selected()).toEqual(["true", "false"]);
    expect(screen.getByRole("region", { name: "Calendars" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Tasks" })).toBeNull();
    await act(async () => void fireEvent.click(tab("Tasks")));
    expect(selected()).toEqual(["false", "true"]);
    expect(screen.getByRole("heading", { name: "Tasks" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Tasks" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Calendars" })).toBeNull();
    expect(localStorage.getItem("calm.sidebarMode")).toBe(JSON.stringify("tasks"));
    await act(async () => void fireEvent.click(tab("Calendars")));
    expect(screen.getByRole("region", { name: "Calendars" })).toBeTruthy();
  });

  it("switching to the other list plays a switch; the shown one is silent", async () => {
    const { scope } = await show();
    const sounds = watch(scope, soundPlayed);
    await act(async () => void fireEvent.click(tab("Calendars")));
    expect(sounds).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(tab("Tasks")));
    expect([tab("Calendars").className, tab("Tasks").className]).toEqual([
      expect.not.stringContaining("modeOn"),
      expect.stringContaining("modeOn"),
    ]);
    expect([tab("Calendars").className, tab("Tasks").className]).toEqual([
      expect.not.stringMatching(/_key_/),
      expect.stringMatching(/_key_/),
    ]);
    await act(async () => void fireEvent.click(tab("Tasks")));
    await act(async () => void fireEvent.click(tab("Calendars")));
    expect(sounds.mock.calls).toEqual([["switch"], ["switch"]]);
  });

  it("the tasks stay while the open one has a wrong date", async () => {
    await show();
    await act(async () => void fireEvent.click(tab("Tasks")));
    const editor = document.createElement("form");
    editor.dataset.taskEditor = "";
    editor.appendChild(document.createElement("input")).setCustomValidity("wrong");
    document.body.append(editor);
    const asked = vi.fn();
    const off = tasksPanelRequested.watch(asked);
    await act(async () => void fireEvent.click(tab("Calendars")));
    off();
    expect(selected()).toEqual(["false", "true"]);
    expect(asked).toHaveBeenCalledTimes(1);
    editor.remove();
    await act(async () => void fireEvent.click(tab("Calendars")));
    expect(selected()).toEqual(["true", "false"]);
  });
});

describe("the panel of the preview", () => {
  const preview: Account[] = [{ email: "demo", signedIn: true, features: [] }];
  const signIn = () => screen.queryByRole("button", { name: "Sign in with Google" });

  it("offers to sign in", async () => {
    await show({ accounts: preview, calendars: [] });
    expect(signIn()).toBeTruthy();
  });

  it("shows Update once a newer version is found, in the calendars and in the tasks", async () => {
    await show({ accounts: preview, calendars: [], values: [[$updateVersion, "0.21.0"]] });
    const update = () => screen.queryByRole("button", { name: "Update" });
    expect(update()).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Tasks" }));
    expect(update()).toBeTruthy();
    cleanup();
    const { container } = await show({ accounts: preview, calendars: [] });
    expect(update()).toBeNull();
    expect(container.querySelector("[class*=account]")).toBeNull();
  });

  it("leaves the offer to the sign-in card while it is open", async () => {
    await show({ accounts: preview, calendars: [], ui: <Sidebar intro /> });
    expect(signIn()).toBeNull();
  });

  it("shows the calendars to someone signed in", async () => {
    await show();
    expect(signIn()).toBeNull();
    expect(screen.getByText("Personal")).toBeTruthy();
  });
});
