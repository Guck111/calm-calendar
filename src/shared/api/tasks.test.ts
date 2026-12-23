import { beforeEach, describe, expect, it, vi } from "vitest";
import { addCalendarDays, startOfDay } from "@/shared/lib/date";

const googleRequest = vi.fn();
vi.mock("./bridge", () => ({
  googleRequest: (...args: unknown[]) => googleRequest(...args),
  isAppError: (e: unknown) => typeof e === "object" && e !== null && "kind" in e,
}));

const { clearCache } = await import("./cache");
const { calendarRef } = await import("./calendar");
const { clearCompleted, createTask, deleteTask, dueFromApi, dueToApi, listChangedTasks, listTaskLists, listTasks, moveTask, patchTask } = await import(
  "./tasks"
);
type Task = import("./tasks").Task;
type TaskList = import("./tasks").TaskList;

const ME = "me@gmail.com";
const list: TaskList = { id: calendarRef(ME, "MTIz"), googleId: "MTIz", account: ME, title: "My Tasks" };
const NOW = new Date(2026, 10, 11, 9, 50);

const task = (over: Partial<Task> = {}): Task => ({
  key: `${list.id}\u0000t1`,
  id: "t1",
  listId: list.id,
  account: ME,
  title: "Call the bank",
  completed: false,
  position: "00000000000000000001",
  ...over,
});

beforeEach(() => {
  googleRequest.mockReset();
  clearCache();
});

describe("the day of a task", () => {
  it("is the date Google stores, whatever the time zone of the computer", () => {
    // Google keeps only the date and sends it as midnight UTC: read through a local clock it would
    // land on the day before west of Greenwich
    expect(dueFromApi("2026-11-25T00:00:00.000Z")).toBe("2026-11-25");
    expect(dueFromApi("2026-11-25T23:59:59.000Z")).toBe("2026-11-25");
    expect(dueToApi("2026-11-25")).toBe("2026-11-25T00:00:00.000Z");
    expect(dueFromApi(dueToApi("2026-03-01"))).toBe("2026-03-01");
  });
});

describe("reading", () => {
  it("task lists belong to their account", async () => {
    googleRequest.mockResolvedValue({ items: [{ id: "MTIz", title: "My Tasks" }, { id: "aG9tZQ" }] });
    expect(await listTaskLists(ME)).toEqual([
      list,
      { id: calendarRef(ME, "aG9tZQ"), googleId: "aG9tZQ", account: ME, title: "" },
    ]);
    expect(googleRequest).toHaveBeenCalledWith(ME, "GET", "/tasks/v1/users/@me/lists", { maxResults: "100" });
  });

  it("open tasks come whole, completed ones only for the last 30 days, both through every page", async () => {
    const open = { showCompleted: "false", maxResults: "100" };
    googleRequest.mockImplementation(async (_account, _method, _path, query: Record<string, string>) => {
      if (query.showCompleted === "false") {
        return query.pageToken
          ? { items: [{ id: "t2", title: "Renew passport", status: "needsAction", position: "2", parent: "t1" }] }
          : {
              items: [
                { id: "t1", title: "Call the bank", notes: "Ask about the card", status: "needsAction", due: "2026-11-09T00:00:00.000Z", position: "1" },
                { id: "gone", title: "Deleted", status: "needsAction", deleted: true, position: "0" },
              ],
              nextPageToken: "p2",
            };
      }
      return {
        items: [
          { id: "t3", title: "Pay rent", status: "completed", completed: "2026-11-10T08:00:00.000Z", hidden: true, position: "3" },
          // Google may answer this request with open tasks too: they are already in the first one
          { id: "t1", title: "Call the bank", status: "needsAction", position: "1" },
        ],
      };
    });

    const tasks = await listTasks(list, NOW);

    expect(tasks).toEqual([
      { ...task({ notes: "Ask about the card", due: "2026-11-09", position: "1" }) },
      task({ key: `${list.id}\u0000t2`, id: "t2", title: "Renew passport", position: "2", parent: "t1" }),
      task({ key: `${list.id}\u0000t3`, id: "t3", title: "Pay rent", completed: true, position: "3" }),
    ]);
    const queries = googleRequest.mock.calls.map((c) => c[3]);
    expect(googleRequest.mock.calls.every((c) => c[2] === "/tasks/v1/lists/MTIz/tasks")).toBe(true);
    expect(queries).toContainEqual(open);
    expect(queries).toContainEqual({ ...open, pageToken: "p2" });
    expect(queries).toContainEqual({
      showCompleted: "true",
      showHidden: "true",
      maxResults: "100",
      completedMin: new Date(2026, 9, 12).toISOString(),
    });
  });

  it("without a network the last saved list is shown", async () => {
    googleRequest.mockResolvedValue({ items: [{ id: "t1", title: "Call the bank", status: "needsAction", position: "1" }] });
    await listTasks(list, NOW);
    googleRequest.mockRejectedValue({ kind: "network", message: "offline" });
    expect((await listTasks(list, NOW)).map((t) => t.title)).toEqual(["Call the bank"]);
  });

  it("a list and a task keep the time Google last changed them", async () => {
    googleRequest.mockResolvedValue({ items: [{ id: "MTIz", title: "My Tasks", updated: "2026-11-01T10:00:00.000Z" }] });
    expect(await listTaskLists(ME)).toEqual([{ ...list, updated: "2026-11-01T10:00:00.000Z" }]);
    googleRequest.mockResolvedValue({ items: [{ id: "t1", title: "Call the bank", status: "needsAction", position: "1", updated: "2026-11-02T10:00:00.000Z" }] });
    expect(await listTasks(list, NOW)).toEqual([task({ position: "1", updated: "2026-11-02T10:00:00.000Z" })]);
  });
});

describe("changes since the last read", () => {
  const MARK = "2026-11-11T09:00:00.000Z";
  const changes = {
    showCompleted: "true",
    showHidden: "true",
    showDeleted: "true",
    maxResults: "100",
    // Google's clocks may lag one another: a couple of minutes before the mark
    updatedMin: "2026-11-11T08:58:00.000Z",
  };

  it("are asked of Google once per page, everything changed after a moment shortly before the mark", async () => {
    googleRequest.mockImplementation(async (_account, _method, _path, query: Record<string, string>) =>
      query.pageToken
        ? { items: [{ id: "t2", title: "Renew passport", status: "needsAction", position: "2", updated: "2026-11-11T09:20:00.000Z" }] }
        : { items: [{ id: "t1", title: "Call the bank", status: "needsAction", position: "1", updated: "2026-11-11T09:10:00.000Z" }], nextPageToken: "p2" },
    );

    const read = await listChangedTasks(list, MARK, NOW);

    expect(read.changed.map((x) => x.id)).toEqual(["t1", "t2"]);
    expect(read.gone).toEqual([]);
    expect(read.mark).toBe("2026-11-11T09:20:00.000Z");
    expect(googleRequest.mock.calls).toEqual([
      [ME, "GET", "/tasks/v1/lists/MTIz/tasks", changes],
      [ME, "GET", "/tasks/v1/lists/MTIz/tasks", { ...changes, pageToken: "p2" }],
    ]);
  });

  it("deleted tasks and ones completed before the last 30 days are gone, a task completed lately is kept", async () => {
    googleRequest.mockResolvedValue({
      items: [
        { id: "gone", title: "Deleted", status: "needsAction", deleted: true, position: "0", updated: "2026-11-11T09:30:00.000Z" },
        { id: "old", title: "Old", status: "completed", completed: "2026-10-01T08:00:00.000Z", hidden: true, position: "1", updated: "2026-11-11T09:05:00.000Z" },
        { id: "rent", title: "Pay rent", status: "completed", completed: "2026-11-11T09:01:00.000Z", position: "2", updated: "2026-11-11T09:01:00.000Z" },
      ],
    });

    const read = await listChangedTasks(list, MARK, NOW);

    expect(read.changed).toEqual([
      task({ key: `${list.id}\u0000rent`, id: "rent", title: "Pay rent", completed: true, position: "2", updated: "2026-11-11T09:01:00.000Z" }),
    ]);
    expect(read.gone).toEqual([`${list.id}\u0000gone`, `${list.id}\u0000old`]);
    expect(read.mark).toBe("2026-11-11T09:30:00.000Z");
  });

  it("a task opened again keeps the day it was once completed and is kept; one completed right at the start of the 30 days is kept too", async () => {
    const since = addCalendarDays(startOfDay(NOW), -30).toISOString();
    googleRequest.mockResolvedValue({
      items: [
        { id: "again", title: "Again", status: "needsAction", completed: "2026-10-01T08:00:00.000Z", position: "0", updated: "2026-11-11T09:30:00.000Z" },
        { id: "edge", title: "Edge", status: "completed", completed: since, position: "1", updated: "2026-11-11T09:30:00.000Z" },
      ],
    });
    const read = await listChangedTasks(list, MARK, NOW);
    expect(read.changed.map((x) => x.id)).toEqual(["again", "edge"]);
    expect(read.gone).toEqual([]);
  });

  it("nothing changed: no mark of its own, nothing saved for a read without a network", async () => {
    googleRequest.mockResolvedValue({});
    expect(await listChangedTasks(list, MARK, NOW)).toEqual({ changed: [], gone: [] });
    googleRequest.mockRejectedValue({ kind: "network", message: "offline" });
    await expect(listChangedTasks(list, MARK, NOW)).rejects.toMatchObject({ kind: "network" });
  });
});

describe("changing", () => {
  it("a new task goes to its list with a title, notes and a day", async () => {
    googleRequest.mockResolvedValue({ id: "t9", title: "Book flights", status: "needsAction", due: "2026-11-12T00:00:00.000Z", position: "0" });
    const created = await createTask(list, { title: "Book flights", due: "2026-11-12" });
    expect(googleRequest).toHaveBeenCalledWith(ME, "POST", "/tasks/v1/lists/MTIz/tasks", undefined, {
      title: "Book flights",
      due: "2026-11-12T00:00:00.000Z",
    });
    expect(created).toMatchObject({ id: "t9", listId: list.id, account: ME, due: "2026-11-12", completed: false });
  });

  it("a new subtask goes under its task", async () => {
    googleRequest.mockResolvedValue({ id: "t9", title: "Passport photos", status: "needsAction", parent: "t1", position: "0" });
    const created = await createTask(list, { title: "Passport photos", parent: "t1" });
    expect(googleRequest).toHaveBeenCalledWith(ME, "POST", "/tasks/v1/lists/MTIz/tasks", { parent: "t1" }, { title: "Passport photos" });
    expect(created).toMatchObject({ id: "t9", parent: "t1" });
  });

  it("a task moves under another one, or out to the list right after a given task", async () => {
    googleRequest.mockResolvedValue({ id: "t1", title: "Call the bank", status: "needsAction", parent: "t0", position: "0" });
    const path = "/tasks/v1/lists/MTIz/tasks/t1/move";
    expect(await moveTask(task(), { parent: "t0" })).toMatchObject({ parent: "t0", listId: list.id });
    expect(googleRequest).toHaveBeenLastCalledWith(ME, "POST", path, { parent: "t0" });
    await moveTask(task({ parent: "t0" }), { previous: "t0" });
    expect(googleRequest).toHaveBeenLastCalledWith(ME, "POST", path, { previous: "t0" });
  });

  it("only what changed is sent", async () => {
    googleRequest.mockResolvedValue({ id: "t1", title: "Call the bank", status: "needsAction", position: "1" });
    const path = "/tasks/v1/lists/MTIz/tasks/t1";

    await patchTask(task(), { title: "Call the bank today" });
    expect(googleRequest).toHaveBeenLastCalledWith(ME, "PATCH", path, undefined, { title: "Call the bank today" });

    await patchTask(task(), { due: "2026-11-13" });
    expect(googleRequest).toHaveBeenLastCalledWith(ME, "PATCH", path, undefined, { due: "2026-11-13T00:00:00.000Z" });

    await patchTask(task({ due: "2026-11-13" }), { due: null });
    expect(googleRequest).toHaveBeenLastCalledWith(ME, "PATCH", path, undefined, { due: null });

    await patchTask(task(), { notes: "" });
    expect(googleRequest).toHaveBeenLastCalledWith(ME, "PATCH", path, undefined, { notes: "" });
  });

  it("done and not done are Google's two statuses", async () => {
    googleRequest.mockResolvedValue({ id: "t1", status: "completed", position: "1" });
    await patchTask(task(), { completed: true });
    expect(googleRequest.mock.lastCall?.[4]).toEqual({ status: "completed" });
    await patchTask(task({ completed: true }), { completed: false });
    expect(googleRequest.mock.lastCall?.[4]).toEqual({ status: "needsAction", completed: null });
  });

  it("a clearing Google took whole ends without an error", async () => {
    googleRequest.mockResolvedValue(null);
    await expect(clearCompleted([task({ id: "t2", completed: true })])).resolves.toBeUndefined();
  });

  it("a clearing Google refused for every task says it deleted none", async () => {
    googleRequest.mockRejectedValue({ kind: "network", message: "offline" });
    await expect(clearCompleted([task({ id: "t2", completed: true })])).rejects.toMatchObject({ kind: "network", deleted: 0 });
  });

  it("clears the subtasks before the tasks they are under, also when the task stays", async () => {
    googleRequest.mockResolvedValue(null);
    const done = (id: string, parent?: string) => task({ id, parent, completed: true });
    await clearCompleted([done("t2"), done("t3", "t2"), done("t4"), done("t5", "open")]);
    expect(googleRequest.mock.calls.map((c) => String(c[2]).split("/").at(-1))).toEqual(["t3", "t5", "t2", "t4"]);
  });

  it("ids are encoded in the path", async () => {
    googleRequest.mockResolvedValue(null);
    await deleteTask(task({ id: "a/b?c" }));
    expect(googleRequest).toHaveBeenCalledWith(ME, "DELETE", "/tasks/v1/lists/MTIz/tasks/a%2Fb%3Fc");
  });

  it("clearing deletes every completed task given and reports the ones that stayed", async () => {
    googleRequest.mockImplementation(async (_a, _m, path: string) => {
      if (path.endsWith("/t3")) throw { kind: "google", message: "500: Backend Error" };
      return null;
    });
    const done = [task({ id: "t2", completed: true }), task({ id: "t3", completed: true })];
    await expect(clearCompleted(done)).rejects.toMatchObject({ kind: "google", message: "500: Backend Error", deleted: 1 });
    expect(googleRequest.mock.calls.map((c) => `${c[1]} ${c[2]}`)).toEqual([
      "DELETE /tasks/v1/lists/MTIz/tasks/t2",
      "DELETE /tasks/v1/lists/MTIz/tasks/t3",
    ]);
  });
});
