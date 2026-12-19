import { allSettled, fork } from "effector";
import { expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), broadcast: vi.fn() }));
vi.mock("./invoke", async (real) => ({ ...(await real<object>()), inTauri: true, invoke: ipc.invoke }));
vi.mock("./bus", async (real) => ({ ...(await real<object>()), broadcast: ipc.broadcast }));

it.each([true, false])("restoring a client informs other windows and ends the preview only with a saved token (%s)", async (signedIn) => {
  vi.resetModules();
  const { fetchStatusFx, saveClientFx } = await import("../../model/auth");
  const { sessionStatus } = await import("./session");
  const account = { email: "saved@example.com", signedIn, features: [] };
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  ipc.invoke.mockReset().mockResolvedValueOnce(7);
  ipc.broadcast.mockClear();
  try {
    await sessionStatus({ clientSource: "none", accounts: [account] });
    const scope = fork({ handlers: [
      [saveClientFx, async () => {}],
      [fetchStatusFx, () => sessionStatus({ clientSource: "file", accounts: [account] })],
    ] });
    await allSettled(saveClientFx, { scope, params: { clientId: "id", clientSecret: "secret" } });
    expect(ipc.broadcast).toHaveBeenCalledWith("auth-changed");
    expect(ipc.invoke.mock.calls.filter(([name]) => name === "demo_clear")).toEqual(signedIn ? [["demo_clear", { generation: 7 }]] : []);
    expect(reload).toHaveBeenCalledTimes(signedIn ? 1 : 0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("starts one preview session however often the status is read, and none for someone signed in", async () => {
  vi.resetModules();
  const preview = await import("./session");
  ipc.invoke.mockReset().mockResolvedValue(7);
  await preview.sessionStatus({ clientSource: "none", accounts: [] });
  await preview.sessionStatus({ clientSource: "none", accounts: [] });
  expect(ipc.invoke.mock.calls).toEqual([["demo_generation"]]);
  vi.resetModules();
  const real = await import("./session");
  ipc.invoke.mockClear();
  await real.sessionStatus({ clientSource: "file", accounts: [{ email: "saved@example.com", signedIn: true, features: [] }] });
  expect(ipc.invoke).not.toHaveBeenCalled();
});

it("without a window takes the new status as it is", async () => {
  vi.resetModules();
  const { sessionStatus } = await import("./session");
  const signedIn = { clientSource: "file" as const, accounts: [{ email: "saved@example.com", signedIn: true, features: [] }] };
  ipc.invoke.mockReset().mockResolvedValue(7);
  await sessionStatus({ clientSource: "none", accounts: [] });
  expect(await sessionStatus(signedIn)).toBe(signedIn);
});

it("informs every window once when the last account expires", async () => {
  vi.resetModules();
  const { sessionStatus } = await import("./session");
  const account = { email: "saved@example.com", signedIn: true, features: [] };
  const reload = vi.fn();
  vi.stubGlobal("window", { location: { reload } });
  ipc.broadcast.mockClear();
  try {
    await sessionStatus({ clientSource: "file", accounts: [account] });
    const expired = { clientSource: "file" as const, accounts: [{ ...account, signedIn: false }] };
    await sessionStatus(expired);
    await sessionStatus(expired);
    expect(ipc.broadcast.mock.calls).toEqual([["auth-changed", { expired: true }]]);
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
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
