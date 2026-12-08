// @vitest-environment jsdom
// In the browser (npm run dev, interface tests) the version Rust would find on GitHub is played by a localStorage switch
import { afterEach, describe, expect, it } from "vitest";
import { foundUpdate, installUpdate, updateNotInstalled } from "./update";

afterEach(() => localStorage.clear());

describe("update in the browser", () => {
  it("the mockUpdate switch plays a version found on GitHub", async () => {
    expect(await foundUpdate()).toBeNull();
    localStorage.setItem("calm.mockUpdate", JSON.stringify("0.20.0"));
    expect(await foundUpdate()).toBe("0.20.0");
  });

  it("a switch that holds no version finds nothing", async () => {
    localStorage.setItem("calm.mockUpdate", "true");
    expect(await foundUpdate()).toBeNull();
  });

  it("no update was started before, so none failed to install", async () => {
    expect(await updateNotInstalled()).toBe(false);
  });

  it("installing does nothing without the app", async () => {
    await expect(installUpdate()).resolves.toBeUndefined();
  });
});
