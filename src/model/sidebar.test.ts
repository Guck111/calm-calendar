// The side panel: hidden by its button in a wide window, a pull-out panel over the calendar in a narrow one
import { allSettled, fork } from "effector";
import { describe, expect, it } from "vitest";
import { quickFocusRequested } from "./quick";
import {
  $sidebar,
  $sidebarMode,
  narrowChanged,
  sidebarClosed,
  sidebarModeChanged,
  sidebarToggled,
  tasksPanelRequested,
  signInPanelRequested,
} from "./sidebar";
import { taskOpened } from "./tasks";
import "./tasks-reading";
import "./tasks-shared";

it("a widget sign-in request reveals calendars even on a narrow screen with tasks selected", async () => {
  const { scope } = await setup(true);
  await allSettled(sidebarModeChanged, { scope, params: "tasks" });
  await allSettled(signInPanelRequested, { scope });
  expect(scope.getState($sidebarMode)).toBe("calendars");
  expect(scope.getState($sidebar).shown).toBe(true);
});

const setup = async (narrow: boolean) => {
  const scope = fork();
  await allSettled(narrowChanged, { scope, params: narrow });
  return { scope, state: () => scope.getState($sidebar) };
};

describe("side panel in a wide window", () => {
  it("is shown beside the calendar until its button hides it", async () => {
    const { scope, state } = await setup(false);
    expect(state()).toEqual({ shown: true, over: false });
    await allSettled(sidebarToggled, { scope });
    expect(state()).toEqual({ shown: false, over: false });
    await allSettled(sidebarToggled, { scope });
    expect(state()).toEqual({ shown: true, over: false });
  });

  it("stays when something asks to close a pulled-out panel", async () => {
    const { scope, state } = await setup(false);
    await allSettled(sidebarClosed, { scope });
    expect(state().shown).toBe(true);
  });

  it("comes back when quick add is asked for", async () => {
    const { scope, state } = await setup(false);
    await allSettled(sidebarToggled, { scope });
    await allSettled(quickFocusRequested, { scope });
    expect(state()).toEqual({ shown: true, over: false });
  });
});

describe("side panel in a narrow window", () => {
  it("is hidden, and its button pulls it out over the calendar", async () => {
    const { scope, state } = await setup(true);
    expect(state()).toEqual({ shown: false, over: true });
    await allSettled(sidebarToggled, { scope });
    expect(state()).toEqual({ shown: true, over: true });
    await allSettled(sidebarClosed, { scope });
    expect(state()).toEqual({ shown: false, over: true });
  });

  it("pulls out for quick add", async () => {
    const { scope, state } = await setup(true);
    await allSettled(quickFocusRequested, { scope });
    expect(state()).toEqual({ shown: true, over: true });
  });

  it("does not change the choice made for a wide window", async () => {
    const { scope, state } = await setup(false);
    await allSettled(sidebarToggled, { scope });
    await allSettled(narrowChanged, { scope, params: true });
    await allSettled(sidebarToggled, { scope });
    await allSettled(narrowChanged, { scope, params: false });
    expect(state()).toEqual({ shown: false, over: false });
  });

  it("folds back when the window gets narrow again", async () => {
    const { scope, state } = await setup(true);
    await allSettled(sidebarToggled, { scope });
    await allSettled(narrowChanged, { scope, params: false });
    await allSettled(narrowChanged, { scope, params: true });
    expect(state()).toEqual({ shown: false, over: true });
  });
});

describe("calendars or tasks in the panel", () => {
  it("lists calendars until the other tab is chosen", async () => {
    const { scope } = await setup(false);
    expect(scope.getState($sidebarMode)).toBe("calendars");
    await allSettled(sidebarModeChanged, { scope, params: "tasks" });
    expect(scope.getState($sidebarMode)).toBe("tasks");
    await allSettled(sidebarModeChanged, { scope, params: "calendars" });
    expect(scope.getState($sidebarMode)).toBe("calendars");
  });

  it("asking for the tasks brings a hidden panel back in a wide window", async () => {
    const { scope, state } = await setup(false);
    await allSettled(sidebarToggled, { scope });
    await allSettled(tasksPanelRequested, { scope });
    expect(state()).toEqual({ shown: true, over: false });
    expect(scope.getState($sidebarMode)).toBe("tasks");
  });

  it("asking for the tasks pulls the panel out in a narrow window", async () => {
    const { scope, state } = await setup(true);
    await allSettled(tasksPanelRequested, { scope });
    expect(state()).toEqual({ shown: true, over: true });
    expect(scope.getState($sidebarMode)).toBe("tasks");
  });

  it("opening a task shows it in the panel; closing it leaves the panel as it is", async () => {
    const { scope, state } = await setup(true);
    await allSettled(taskOpened, { scope, params: "list\u0000task" });
    expect(state().shown).toBe(true);
    expect(scope.getState($sidebarMode)).toBe("tasks");
    await allSettled(sidebarClosed, { scope });
    await allSettled(taskOpened, { scope, params: null });
    expect(state().shown).toBe(false);
  });
});
