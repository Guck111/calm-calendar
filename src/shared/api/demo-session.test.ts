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
