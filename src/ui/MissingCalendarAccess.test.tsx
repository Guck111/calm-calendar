// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createWatch, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $calendarAccessFocused, calendarAccessClosed, calendarAccessRetryClicked } from "../model/auth";
import { setLang } from "../shared/i18n";
import { Provider } from "effector-react";
import { renderIn } from "./app-scope.test-utils";
import { MissingCalendarAccess, PanelHidden } from "./MissingCalendarAccess";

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
