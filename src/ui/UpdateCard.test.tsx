// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installUpdateFx, readNotInstalledFx, readUpdateFx } from "../model/update";
import { checkStoreFx } from "../model/store-build";
import { welcomeClosed } from "../model/welcome";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { UpdateCard } from "./UpdateCard";

const bus = vi.hoisted(() => ({
  listeners: new Map<string, (payload: unknown) => void>(),
  registering: [] as (() => void)[],
  slow: false,
}));
vi.mock("../shared/api/bus", async (real) => ({
  ...(await real<object>()),
  subscribe: (name: string, handler: (payload: unknown) => void, listening?: () => void) => {
    bus.listeners.set(name, handler);
    if (bus.slow) bus.registering.push(() => listening?.());
    else listening?.();
    return () => bus.listeners.delete(name);
  },
}));

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  bus.listeners.clear();
  bus.registering.length = 0;
  bus.slow = false;
  setLang("ru");
});

const show = async (found: string | null, install = vi.fn(async () => {})) => {
  const scope = fork({ handlers: [[readUpdateFx, async () => found], [installUpdateFx, install]] as never });
  await allSettled(welcomeClosed, { scope });
  renderIn(scope, <UpdateCard />);
  return { scope, install };
};

const showFromStore = async (install = vi.fn(async () => {})) => {
  const scope = fork({ handlers: [[readUpdateFx, async () => "0.19.3.0"], [checkStoreFx, async () => true], [installUpdateFx, install]] as never });
  await allSettled(welcomeClosed, { scope });
  await allSettled(checkStoreFx, { scope });
  renderIn(scope, <UpdateCard />);
  await vi.waitFor(() => expect(storeCard()).toBeTruthy());
  return install;
};

const storeCard = () => screen.queryByRole("complementary", { name: "A new version is out" });
const card = () => screen.queryByRole("complementary", { name: "Version 0.20.0 is out" });

describe("update card", () => {
  it("offers the found version calmly in the corner, without taking the focus", async () => {
    await show("0.20.0");
    await vi.waitFor(() => expect(card()?.tagName).toBe("ASIDE"));
    expect(
      screen.getByText("The app will close for a few seconds and reopen with the new version. If Windows asks for permission, allow it, or the update won't install."),
    ).toBeTruthy();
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

  it("asks what was found only once it listens: a version found in between is not missed", async () => {
    bus.slow = true;
    const read = vi.fn(async () => "0.20.0");
    const scope = fork({ handlers: [[readUpdateFx, read]] as never });
    await allSettled(welcomeClosed, { scope });
    renderIn(scope, <UpdateCard />);
    await Promise.resolve();
    expect(read).not.toHaveBeenCalled();
    bus.registering.forEach((done) => done());
    await vi.waitFor(() => expect(card()).toBeTruthy());
    expect(read).toHaveBeenCalledTimes(1);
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
    // the app is about to close: putting the card away would leave it closing without a word
    expect(screen.getAllByRole("button", { name: "Later" }).map((b) => (b as HTMLButtonElement).disabled)).toEqual([true, true]);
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

  const showNotInstalled = async (problem: "declined" | "failed") => {
    const scope = fork({
      handlers: [
        [readUpdateFx, async () => "0.20.0"],
        [readNotInstalledFx, async () => problem],
        [installUpdateFx, async () => {}],
      ] as never,
    });
    await allSettled(welcomeClosed, { scope });
    renderIn(scope, <UpdateCard />);
  };

  it("says why the update started before this run did not install, until it is tried again", async () => {
    await showNotInstalled("declined");
    await vi.waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "The update wasn't installed because Windows didn't get permission. Try again and allow it when Windows asks.",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("a try in this run that failed is what the card says, also after it shows again", async () => {
    const scope = fork({
      handlers: [
        [readUpdateFx, async () => "0.20.0"],
        [readNotInstalledFx, async () => "declined"],
        [
          installUpdateFx,
          async () => {
            throw new Error("download failed");
          },
        ],
      ] as never,
    });
    await allSettled(welcomeClosed, { scope });
    renderIn(scope, <UpdateCard />);
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Windows didn't get permission"));
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't update. Try again later."));
    cleanup();
    renderIn(scope, <UpdateCard />);
    await vi.waitFor(() => expect(card()).toBeTruthy());
    await allSettled(scope);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't update. Try again later.");
  });

  it("an update before this run that failed for another reason says only that it failed", async () => {
    await showNotInstalled("failed");
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Couldn't update. Try again later."));
  });

  it.each([0, 1])("Later closes it, the cross as well as the button (%i)", async (index) => {
    await show("0.20.0");
    await vi.waitFor(() => expect(card()).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: "Later" })[index]);
    await vi.waitFor(() => expect(card()).toBeNull());
  });

  it("in the Store build says nothing about a version number or permission, and installs through Windows' question", async () => {
    const install = await showFromStore();
    expect(storeCard()!.textContent).toBe(
      "A new version is outWindows will ask you to confirm the update. The app will then close for a few seconds and reopen with the new version.LaterUpdate and restart",
    );
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    expect(storeCard()).toBeTruthy();
  });

  it("in the Store build says the Store did not open, not that the update failed", async () => {
    await showFromStore(
      vi.fn(async () => {
        throw new Error("no Store");
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Couldn't open Microsoft Store. Open it yourself and search for Calm Calendar."),
    );
  });

  it("in the Store build Later puts the card off too", async () => {
    await showFromStore();
    fireEvent.click(screen.getAllByRole("button", { name: "Later" })[1]);
    await vi.waitFor(() => expect(storeCard()).toBeNull());
  });

  it("while the Store installs the button waits", async () => {
    let finish = () => {};
    await showFromStore(vi.fn(() => new Promise<void>((resolve) => (finish = resolve))));
    fireEvent.click(screen.getByRole("button", { name: "Update and restart" }));
    await vi.waitFor(() => expect((screen.getByRole("button", { name: "Updating…" }) as HTMLButtonElement).disabled).toBe(true));
    finish();
  });
});
