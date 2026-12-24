import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), broadcast: vi.fn() }));
vi.mock("./invoke", async (real) => ({ ...(await real<object>()), inTauri: true, invoke: ipc.invoke }));
vi.mock("./bus", async (real) => ({ ...(await real<object>()), broadcast: ipc.broadcast }));

it.each([true, false])("a saved account without a client is never the preview, and restoring the client informs the other windows (signed in: %s)", async (signedIn) => {
  vi.resetModules();
  const { fetchStatusFx, saveClientFx } = await import("@/model/auth");
  const { sessionStatus } = await import("./session");
  const account = { email: "saved@example.com", signedIn, features: [] };
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  ipc.invoke.mockReset().mockResolvedValueOnce(7);
  ipc.broadcast.mockClear();
  try {
    const withoutClient = { clientSource: "none" as const, accounts: [account] };
    expect(await sessionStatus(withoutClient)).toBe(withoutClient);
    const scope = fork({ handlers: [
      [saveClientFx, async () => {}],
      [fetchStatusFx, () => sessionStatus({ clientSource: "file", accounts: [account] })],
    ] });
    await allSettled(saveClientFx, { scope, params: { clientId: "id", clientSecret: "secret" } });
    expect(ipc.broadcast).toHaveBeenCalledWith("auth-changed");
    expect(ipc.invoke).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("starts one preview session however often the status is read, and none for someone signed in", async () => {
  vi.resetModules();
  const preview = await import("./session");
  ipc.invoke.mockReset().mockResolvedValue(7);
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  await preview.sessionStatus({ clientSource: "none", accounts: [] });
  await preview.sessionStatus({ clientSource: "none", accounts: [] });
  expect(ipc.invoke.mock.calls.every(([name]) => name === "demo_generation")).toBe(true);
  expect(reload).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.resetModules();
  const real = await import("./session");
  ipc.invoke.mockClear();
  await real.sessionStatus({ clientSource: "file", accounts: [{ email: "saved@example.com", signedIn: true, features: [] }] });
  expect(ipc.invoke).not.toHaveBeenCalled();
});

it("forgets where the events of a signed-out account were moved", async () => {
  vi.resetModules();
  const { sessionStatus } = await import("./session");
  const { movedAwayTo, noteMove } = await import("./write-queue");
  const { calendarRef } = await import("./ref");
  const [home, sport] = ["home", "sport"].map((id) => calendarRef("saved@example.com", id));
  noteMove(home, "e", sport);
  await sessionStatus({ clientSource: "file", accounts: [{ email: "saved@example.com", signedIn: false, features: [] }] });
  expect(movedAwayTo(home, "e")).toBe(sport);
  await sessionStatus({ clientSource: "file", accounts: [{ email: "work@example.com", signedIn: true, features: [] }] });
  expect(movedAwayTo(home, "e")).toBeUndefined();
});

it("without a window takes the new status as it is", async () => {
  vi.resetModules();
  const { sessionStatus } = await import("./session");
  const signedIn = { clientSource: "file" as const, accounts: [{ email: "saved@example.com", signedIn: true, features: [] }] };
  ipc.invoke.mockReset().mockResolvedValue(7);
  await sessionStatus({ clientSource: "none", accounts: [] });
  expect(await sessionStatus(signedIn)).toBe(signedIn);
});

it("informs every window once when the last account expires, and asks to sign in instead of showing examples", async () => {
  vi.resetModules();
  const { sessionStatus } = await import("./session");
  const account = { email: "saved@example.com", signedIn: true, features: [] };
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  ipc.broadcast.mockClear();
  try {
    const other = { ...account, email: "home@example.com" };
    await sessionStatus({ clientSource: "file", accounts: [account, other] });
    await sessionStatus({ clientSource: "file", accounts: [account, { ...other, signedIn: false }] });
    expect(ipc.broadcast).not.toHaveBeenCalled();
    const expired = { clientSource: "file" as const, accounts: [account, other].map((a) => ({ ...a, signedIn: false })) };
    expect(await sessionStatus(expired)).toBe(expired);
    expect(await sessionStatus(expired)).toBe(expired);
    expect(ipc.broadcast.mock.calls).toEqual([["auth-changed", { expired: true }]]);
    expect(reload).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("a sign-in that ends", () => {
  const account = { email: "saved@example.com", signedIn: true, features: [] };
  const signedIn = { clientSource: "file" as const, accounts: [account] };
  const expired = { clientSource: "file" as const, accounts: [{ ...account, signedIn: false }] };
  const signedOut = { clientSource: "file" as const, accounts: [] };
  const form = {
    calendarId: "saved@example.com\u0000primary", title: "Long typed event", allDay: false, startDate: "2027-01-05", endDate: "2027-01-05",
    startTime: "10:00", endTime: "11:00", location: "", description: "", recurrence: [],
  };
  const reload = vi.fn();
  const stored = new Map<string, string>();

  beforeEach(() => {
    vi.resetModules();
    reload.mockClear();
    stored.clear();
    ipc.broadcast.mockClear();
    ipc.invoke.mockReset().mockResolvedValue(7);
    vi.stubGlobal("window", { location: { reload } });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
  });
  afterEach(() => void vi.unstubAllGlobals());

  it("keeps the text of an open event form through an expired sign-in and a new one, and tells the other windows each time", async () => {
    const { $draft, draftOpened, editorClosed } = await import("@/model/editor");
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedIn);
    draftOpened(form);
    for (const time of [1, 2]) {
      expect(await sessionStatus(expired)).toEqual(expired);
      expect(await sessionStatus(expired)).toEqual(expired);
      expect(ipc.broadcast.mock.calls).toEqual(Array(time).fill(["auth-changed", { expired: true }]));
      expect(await sessionStatus(signedIn)).toBe(signedIn);
      expect($draft.getState()).toMatchObject(form);
    }
    expect(reload).not.toHaveBeenCalled();
    editorClosed();
    await sessionStatus(expired);
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps the form of a signed-out window and switches to the preview once the form is gone", async () => {
    const { draftOpened, editorClosed } = await import("@/model/editor");
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedIn);
    draftOpened(form);
    expect(await sessionStatus(signedOut)).toBe(signedOut);
    expect(reload).not.toHaveBeenCalled();
    editorClosed();
    await sessionStatus(signedOut);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("no window shows examples while the main one keeps the form: the others hear of it, also once the form is gone", async () => {
    const { draftOpened, editorClosed } = await import("@/model/editor");
    const main = await import("./session");
    const heard = () => ipc.broadcast.mock.calls.splice(0);
    const inWindow = (search: string) => vi.stubGlobal("window", { location: { reload, search } });
    await main.sessionStatus(signedIn);
    draftOpened(form);
    await main.sessionStatus(signedOut);
    await main.sessionStatus(signedOut);
    expect(heard().filter(([, payload]) => !payload)).toEqual([["auth-changed"]]);
    inWindow("?window=widget");
    vi.resetModules();
    await import("@/model/editor");
    const small = await import("./session");
    expect(await small.sessionStatus(signedOut)).toBe(signedOut);
    expect(await small.sessionStatus(signedOut)).toBe(signedOut);
    expect(heard()).toEqual([]);
    inWindow("");
    editorClosed();
    await main.sessionStatus(signedOut);
    expect(heard()).toEqual([["auth-changed"]]);
    inWindow("?window=widget");
    await small.sessionStatus(signedOut);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("a form open over the examples does not end them", async () => {
    const { draftOpened, editorClosed } = await import("@/model/editor");
    const { sessionStatus } = await import("./session");
    const examples = await sessionStatus(signedOut);
    draftOpened({ ...form, calendarId: "demo\u0000sample" });
    expect(await sessionStatus(signedOut)).toEqual(examples);
    expect(reload).not.toHaveBeenCalled();
    expect(ipc.broadcast).not.toHaveBeenCalled();
    editorClosed();
  });

  it("a main window that starts holds nothing: a form lost with the last run does not keep the examples away", async () => {
    stored.set("calm.formKept", "true");
    await import("@/model/editor");
    const { sessionStatus } = await import("./session");
    expect((await sessionStatus(signedOut)).accounts).toHaveLength(1);
    expect(stored.has("calm.formKept")).toBe(false);
  });

  it("a new sign-in with the form kept lets the next sign-out show the examples", async () => {
    const { draftOpened, editorClosed } = await import("@/model/editor");
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedIn);
    draftOpened(form);
    await sessionStatus(signedOut);
    await sessionStatus(signedIn);
    expect(stored.has("calm.formKept")).toBe(false);
    editorClosed();
  });

  it("a preview that ended and began again without this window starts over in it", async () => {
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedOut);
    ipc.invoke.mockResolvedValue(8);
    await sessionStatus(signedOut);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("switches to the preview under the card of an event that is only looked at", async () => {
    const { eventOpened } = await import("@/model/editor");
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedIn);
    eventOpened({
      key: "k", id: "e", calendarId: form.calendarId, account: account.email, title: "Dentist", allDay: false, recurring: false,
      start: new Date(2027, 0, 5, 10), end: new Date(2027, 0, 5, 11),
    });
    await sessionStatus(signedOut);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("switches a window without a form to the preview once", async () => {
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedIn);
    for (let reads = 0; reads < 2; reads++) expect(await sessionStatus(signedOut)).toBe(signedIn);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("an account gone from the list leaves no saved answers, also when the app quit before its sign-out ended, and before the window starts over", async () => {
    const { recall, remember } = await import("./cache");
    const { sessionStatus } = await import("./session");
    const home = { ...account, email: "home@example.com" };
    remember("saved@example.com|k", "saved", 1);
    remember("home@example.com|k", "home", 1);
    remember("gone@example.com|k", "gone", 1);
    await sessionStatus({ ...signedIn, accounts: [account, home] });
    expect(recall("gone@example.com|k")).toBeUndefined();
    await sessionStatus({ ...signedIn, accounts: [{ ...account, signedIn: false }, home] });
    expect(recall("saved@example.com|k")?.body).toBe("saved");
    await sessionStatus({ ...signedIn, accounts: [home] });
    expect(recall("saved@example.com|k")).toBeUndefined();
    expect(recall("home@example.com|k")?.body).toBe("home");
    expect(ipc.broadcast).not.toHaveBeenCalled();
    let left: unknown;
    reload.mockImplementationOnce(() => (left = recall("home@example.com|k")));
    await sessionStatus(signedOut);
    expect(reload).toHaveBeenCalledOnce();
    expect(left).toBeUndefined();
    expect(ipc.broadcast.mock.calls).toEqual([["auth-changed"]]);
  });

  it("reading the accounts in the preview forgets no answers", async () => {
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedOut);
    await sessionStatus(signedOut);
    expect(stored.has("calm.cache.cleared")).toBe(false);
  });

  it("is not reported by a window that shows the preview", async () => {
    const { sessionStatus } = await import("./session");
    await sessionStatus(signedOut);
    await sessionStatus(signedOut);
    expect(ipc.broadcast).not.toHaveBeenCalled();
  });

  it("brings back the sign-in card closed before, and keeps it closed within one preview", async () => {
    const { sessionStatus } = await import("./session");
    stored.set("calm.demoIntro", "true");
    await sessionStatus(signedOut);
    expect(stored.has("calm.demoIntro")).toBe(true);
    vi.resetModules();
    await (await import("./session")).sessionStatus(signedIn);
    expect(stored.has("calm.demoIntro")).toBe(false);
  });
});

it("can retry a failed cleanup without exposing examples to the signed-in window", async () => {
  vi.resetModules();
  const { inDemo } = await import("./active-account");
  const { sessionStatus } = await import("./session");
  const account = { email: "saved@example.com", signedIn: true, features: [] };
  const signedIn = { clientSource: "file" as const, accounts: [account] };
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  ipc.invoke.mockReset().mockResolvedValueOnce(7).mockRejectedValueOnce(new Error("IPC")).mockResolvedValueOnce(null);
  try {
    await sessionStatus({ clientSource: "none", accounts: [] });
    await expect(sessionStatus(signedIn)).rejects.toThrow("IPC");
    expect(inDemo()).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    await sessionStatus(signedIn);
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
