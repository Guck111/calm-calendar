// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createWatch, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calendarAccessRetryClicked } from "../model/auth";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { MissingCalendarAccess } from "./MissingCalendarAccess";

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
  it("scrolls itself into view as little as needed and puts the focus on Try again without a second jump", async () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    renderIn(fork(), <MissingCalendarAccess />);
    const region = screen.getByRole("region", { name: "Calendar access not granted" });
    expect(scrolled.mock.calls).toEqual([[region, { block: "nearest" }]]);
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(document.activeElement).toBe(retry);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("the scheme shows two calendar permissions, each with a ticked box", () => {
    const view = renderIn(fork(), <MissingCalendarAccess />);
    const rows = [...(view.container.querySelector("div[aria-hidden]")?.children ?? [])];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.querySelectorAll("svg")).toHaveLength(2);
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
