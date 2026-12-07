// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installUpdateFx, readUpdateFx } from "../model/update";
import { welcomeClosed } from "../model/welcome";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { UpdateCard } from "./UpdateCard";

const bus = vi.hoisted(() => ({ listeners: new Map<string, (payload: unknown) => void>() }));
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  subscribe: (name: string, handler: (payload: unknown) => void) => {
    bus.listeners.set(name, handler);
    return () => bus.listeners.delete(name);
  },
}));

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  bus.listeners.clear();
  setLang("ru");
});

const show = async (found: string | null, install = vi.fn(async () => {})) => {
  const scope = fork({ handlers: [[readUpdateFx, async () => found], [installUpdateFx, install]] as never });
  await allSettled(welcomeClosed, { scope });
  renderIn(scope, <UpdateCard />);
  return { scope, install };
};

const card = () => screen.queryByRole("complementary", { name: "Version 0.20.0 is out" });

describe("update card", () => {
  it("offers the found version calmly in the corner, without taking the focus", async () => {
    await show("0.20.0");
    await vi.waitFor(() => expect(card()?.tagName).toBe("ASIDE"));
    expect(screen.getByText("The app will close for a few seconds and reopen with the new version.")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent || b.getAttribute("aria-label"))).toEqual([
      "Later",
      "Later",
      "Update and restart",
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("appears when the app finds a version while the window is open", async () => {
    await show(null);
    expect(screen.queryByRole("complementary")).toBeNull();
    await vi.waitFor(() => expect(bus.listeners.has("update-found")).toBe(true));
    bus.listeners.get("update-found")?.("0.20.0");
    await vi.waitFor(() => expect(card()).toBeTruthy());
  });

  it("Update and restart installs and waits", async () => {
    let finish = () => {};
    const install = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    await show("0.20.0", install);
    await vi.waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    const busy = screen.getByRole("button", { name: "Updating…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    finish();
  });

  it("says when the update failed", async () => {
    await show(
      "0.20.0",
      vi.fn(async () => {
        throw new Error("download failed");
      }),
    );
    await vi.waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't update. Try again later."));
  });

  it.each([0, 1])("Later closes it, the cross as well as the button (%i)", async (index) => {
    await show("0.20.0");
    await vi.waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: "Later" })[index]);
    await vi.waitFor(() => expect(card()).toBeNull());
  });
});
