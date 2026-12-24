// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled, createWatch, type Scope } from "effector";
import { Provider } from "effector-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $authError, $calendarAccessUnderAddAccount, accessRequested, signInCancelClicked, signInFx, signInReopenClicked } from "@/model/auth";
import type { Feature } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { ME, WORK, appScope, renderIn } from "./app-scope.test-utils";
import { GiveAccess } from "./GiveAccess";

// jsdom has no layout and no scrolling
Element.prototype.scrollIntoView = () => {};

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = async (
  feature: Feature = "tasks",
  values: [unknown, unknown][] = [],
  signIn: (hint: unknown) => Promise<string> = () => new Promise<string>(() => {}),
) => {
  const signIns: unknown[] = [];
  const scope: Scope = await appScope({
    values,
    handlers: [[signInFx, (hint: unknown) => (signIns.push(hint), signIn(hint))]],
  });
  renderIn(scope, <GiveAccess account={ME} feature={feature} />);
  return { scope, signIns };
};

const watch = (scope: Scope, unit: Parameters<typeof createWatch>[0]["unit"]) => {
  const fn = vi.fn();
  createWatch({ unit, scope, fn });
  return fn;
};

describe("give access", () => {
  it.each([
    ["tasks", "To see your tasks here, allow access to Google Tasks."],
    ["drive", "To attach a file from this computer, allow the app to save it to your Google Drive."],
    ["freebusy", "To see when guests are busy, allow the app to check availability in Google Calendar."],
  ] as const)("says what the %s permission is for", async (feature, text) => {
    await show(feature);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open the sign-in page again" })).toBeNull();
  });

  it("signs in to this account, and while waiting for the browser offers a way out", async () => {
    const { scope, signIns } = await show();
    const reopen = watch(scope, signInReopenClicked);
    const cancel = watch(scope, signInCancelClicked);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Give access" })));
    expect(signIns).toEqual([ME]);
    const waiting = screen.getByRole("button", { name: "Finish signing in in your browser…" }) as HTMLButtonElement;
    expect(waiting.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Open the sign-in page again" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(reopen).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("calendar boxes unticked while giving access: says what to tick instead of an error line; Try again asks this account again", async () => {
    const message = "Calendar access was not granted. Sign in again and tick both calendar boxes";
    const fails = vi.fn(() => new Promise<string>(() => {})).mockRejectedValueOnce({ kind: "missing_scope", message });
    const { signIns } = await show("tasks", [], fails);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Give access" })));
    expect(screen.getByRole("heading", { name: "Calendar access not granted" })).toBeTruthy();
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.queryByRole("button", { name: "Give access" })).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(signIns).toEqual([ME, ME]);
  });

  it("the sign-in that Try again started gives the focus back to Give access when it ends", async () => {
    let end = (_e: unknown) => {};
    const missing = { kind: "missing_scope", message: "Calendar access was not granted" };
    const fails = vi.fn(() => new Promise<string>((_, reject) => (end = reject))).mockRejectedValueOnce(missing);
    await show("tasks", [], fails);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Give access" })));
    screen.getByRole("button", { name: "Try again" }).focus();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    await act(async () => end({ kind: "cancelled", message: "cancelled" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Give access" }));
  });

  it("the cross of the calendar access screen gives the focus to Give access, which comes back", async () => {
    const missing = { kind: "missing_scope", message: "Calendar access was not granted" };
    await show("tasks", [], async () => Promise.reject(missing));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Give access" })));
    screen.getByRole("button", { name: "Close" }).focus();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Close" })));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Give access" }));
  });

  it("calendar boxes unticked: only the box whose button started the sign-in shows the screen", async () => {
    const scope: Scope = await appScope({
      handlers: [[signInFx, async () => Promise.reject({ kind: "missing_scope", message: "Calendar access was not granted" })]],
    });
    renderIn(
      scope,
      <>
        <GiveAccess account={ME} feature="tasks" />
        <GiveAccess account={ME} feature="drive" />
      </>,
    );
    const drive = screen.getByText("To attach a file from this computer, allow the app to save it to your Google Drive.").parentElement as HTMLElement;
    await act(async () => void fireEvent.click(within(drive).getByRole("button", { name: "Give access" })));
    expect(screen.getAllByRole("heading", { name: "Calendar access not granted" })).toHaveLength(1);
    expect(within(drive).getByRole("heading", { name: "Calendar access not granted" })).toBeTruthy();
  });

  it("calendar boxes unticked for another account: neither the screen nor the error line here", async () => {
    const message = "Calendar access was not granted";
    const { scope } = await show("tasks", [], () => Promise.reject({ kind: "missing_scope", message }));
    await act(async () => void (await allSettled(accessRequested, { scope, params: { account: WORK, feature: "tasks" } })));
    expect(screen.queryByRole("heading", { name: "Calendar access not granted" })).toBeNull();
    expect(screen.queryByText(message)).toBeNull();
    expect(screen.getByRole("button", { name: "Give access" })).toBeTruthy();
  });

  it("a block that now asks for another account answers for that account, not the one before", async () => {
    const scope: Scope = await appScope({
      handlers: [[signInFx, async () => Promise.reject({ kind: "missing_scope", message: "Calendar access was not granted" })]],
    });
    const view = renderIn(scope, <GiveAccess account={ME} feature="freebusy" />);
    view.rerender(
      <Provider value={scope}>
        <GiveAccess account={WORK} feature="freebusy" />
      </Provider>,
    );
    await act(async () => void (await allSettled(accessRequested, { scope, params: { account: WORK, feature: "freebusy" } })));
    expect(scope.getState($calendarAccessUnderAddAccount)).toBe(false);
    await act(async () => void (await allSettled(accessRequested, { scope, params: { account: ME, feature: "freebusy" } })));
    expect(scope.getState($calendarAccessUnderAddAccount)).toBe(true);
  });

  it("shows why the sign-in failed", async () => {
    await show("drive", [[$authError, "Sign-in timed out"]]);
    expect(screen.getByRole("alert").textContent).toBe("Sign-in timed out");
  });
});
