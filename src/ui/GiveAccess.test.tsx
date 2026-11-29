// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createWatch, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $authError, signInCancelClicked, signInFx, signInReopenClicked } from "../model/auth";
import type { Feature } from "../shared/api/types";
import { setLang } from "../shared/i18n";
import { ME, appScope, renderIn } from "./app-scope.test-utils";
import { GiveAccess } from "./GiveAccess";

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = async (feature: Feature = "tasks", values: [unknown, unknown][] = []) => {
  const signIns: unknown[] = [];
  const scope: Scope = await appScope({
    values,
    handlers: [[signInFx, (hint: unknown) => (signIns.push(hint), new Promise<string>(() => {}))]],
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

  it("shows why the sign-in failed", async () => {
    await show("drive", [[$authError, "Sign-in timed out"]]);
    expect(screen.getByText("Sign-in timed out")).toBeTruthy();
  });
});
