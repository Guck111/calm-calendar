// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { allSettled, fork } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkStoreFx } from "../model/store-build";
import { installUpdateFx, readUpdateFx, updateLater, updateWanted } from "../model/update";
import { setLang } from "../shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { UpdateButton } from "./UpdateButton";

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  setLang("ru");
});

const show = async (found: string | null, { install = vi.fn(async () => {}), store = false } = {}) => {
  const scope = fork({ handlers: [[readUpdateFx, async () => found], [installUpdateFx, install], [checkStoreFx, async () => store]] as never });
  await allSettled(checkStoreFx, { scope });
  await allSettled(updateWanted, { scope });
  renderIn(scope, <UpdateButton />);
  return { scope, install };
};

const updateButton = () => screen.queryByRole("button", { name: "Update" });
const dialog = () => screen.queryByRole("dialog", { name: "Update Calm Calendar?" });
const confirm = () => within(dialog()!).getByRole("button", { name: "Update" });

describe("update button next to the sync time", () => {
  it("is not there while no newer version was found", async () => {
    await show(null);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("asks first: the app will close, update and open again", async () => {
    const { install } = await show("0.20.0");
    fireEvent.click(updateButton()!);
    expect(dialog()!.textContent).toBe("Update Calm Calendar?The app will close, update and open again. It takes a little time.CancelUpdate");
    expect(install).not.toHaveBeenCalled();
  });

  it("installs the update once confirmed, as the card does", async () => {
    const { install } = await show("0.20.0");
    fireEvent.click(updateButton()!);
    fireEvent.click(confirm());
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    expect(dialog()).toBeNull();
  });

  it.each([
    ["Cancel", () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))],
    ["Esc", () => fireEvent.keyDown(window, { key: "Escape" })],
  ])("%s closes the question without updating", async (_, close) => {
    const { install } = await show("0.20.0");
    fireEvent.click(updateButton()!);
    close();
    expect(dialog()).toBeNull();
    expect(install).not.toHaveBeenCalled();
  });

  it("stays after Later on the corner card, until the app is updated", async () => {
    const { scope } = await show("0.20.0");
    await allSettled(updateLater, { scope });
    expect(updateButton()).toBeTruthy();
  });

  it("is there in the Store build too, and installs through it", async () => {
    const { install } = await show("0.19.3.0", { store: true });
    fireEvent.click(updateButton()!);
    fireEvent.click(confirm());
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
  });

  it("waits while the update installs", async () => {
    let finish = () => {};
    await show("0.20.0", { install: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))) });
    fireEvent.click(updateButton()!);
    fireEvent.click(confirm());
    await vi.waitFor(() => expect((screen.getByRole("button", { name: "Updating…" }) as HTMLButtonElement).disabled).toBe(true));
    finish();
  });
});
