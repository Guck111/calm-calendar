// @vitest-environment jsdom
import { allSettled, fork } from "effector";
import { afterEach, expect, it, vi } from "vitest";

// spelled out: under another name, what is already saved on a computer would be lost
const TASK_COLLAPSED_KEY = "calm.taskListCollapsed";
const ME = "me@example.com";
const WORK = "me@work.com";
const home = `${ME}\u0000home`;
const office = `${WORK}\u0000office`;

const load = () => {
  vi.resetModules();
  return Promise.all([import("./tasks"), import("./auth")]);
};
const saved = () => JSON.parse(localStorage.getItem(TASK_COLLAPSED_KEY)!) as unknown;

afterEach(() => localStorage.clear());

it("what is collapsed is back after a restart; the lists of the preview are not saved", async () => {
  const [{ taskListFolded }] = await load();
  taskListFolded(home);
  taskListFolded("demo\u0000sample");
  expect(saved()).toEqual({ [home]: true });
  expect((await load())[0].$collapsedTaskLists.getState()).toEqual({ [home]: true });
});

it("a damaged saved value collapses nothing and does not stop the next choice", async () => {
  localStorage.setItem(TASK_COLLAPSED_KEY, "null");
  const [{ taskListFolded }] = await load();
  taskListFolded(home);
  expect(saved()).toEqual({ [home]: true });
});

it.each([
  ["one account", ME, { [office]: true }],
  ["every account", undefined, {}],
])("a sign-out of %s forgets what was collapsed in it", async (_, email, left) => {
  localStorage.setItem(TASK_COLLAPSED_KEY, JSON.stringify({ [home]: true, [office]: true }));
  const [{ $collapsedTaskLists }, { signOutFx }] = await load();
  const scope = fork({ handlers: [[signOutFx, async () => {}]] });
  await allSettled(signOutFx, { scope, params: email });
  expect(scope.getState($collapsedTaskLists)).toEqual(left);
});

// the widget can ask for a task while the main window still loads: nothing is read yet
it("a task opened before the tasks are read expands its list", async () => {
  localStorage.setItem(TASK_COLLAPSED_KEY, JSON.stringify({ [home]: true }));
  const [{ $collapsedTaskLists, taskOpened }] = await load();
  const scope = fork();
  await allSettled(taskOpened, { scope, params: `${home}\u0000tap` });
  expect(scope.getState($collapsedTaskLists)).toEqual({ [home]: false });
});
