// A newer version found on GitHub (installer builds only): the corner card offers it until "Later" for that version
import { allSettled, fork } from "effector";
import { describe, expect, it, vi } from "vitest";
import { logError } from "../shared/lib/log";
import { answerFx, checkNoticeFx, noticeKept } from "./stats-notice";
import { checkStoreFx } from "./store-build";
import { minuteTicked } from "./view";
import { $welcomeOpen, welcomeClosed, welcomeRequested } from "./welcome";

import {
  $installFailed,
  $notInstalled,
  $offeredUpdate,
  $updateVersion,
  installUpdateFx,
  type NotInstalled,
  readNotInstalledFx,
  readUpdateFx,
  updateFound,
  updateInstallClicked,
  updateLater,
  updateWanted,
} from "./update";

vi.mock("../shared/lib/log", async (real) => ({ ...(await real<object>()), logError: vi.fn() }));

const setup = async ({ found = null as string | null, install = async () => {}, notInstalled = null as NotInstalled, store = false } = {}) => {
  const installs: number[] = [];
  const scope = fork({
    handlers: [
      [readUpdateFx, async () => found],
      [readNotInstalledFx, async () => notInstalled],
      [checkStoreFx, async () => store],
      [checkNoticeFx, async () => true],
      [answerFx, async () => {}],
      [
        installUpdateFx,
        async () => {
          installs.push(1);
          await install();
        },
      ],
    ],
  });
  await allSettled(minuteTicked, { scope, params: new Date(2026, 11, 9, 12) });
  await allSettled(checkStoreFx, { scope });
  await allSettled(welcomeClosed, { scope });
  await allSettled(updateWanted, { scope });
  return { scope, installs, open: () => scope.getState($offeredUpdate) !== null };
};

describe("update card", () => {
  it("shows a version found before the window asked", async () => {
    const { scope } = await setup({ found: "0.20.0" });
    expect(scope.getState($offeredUpdate)).toBe("0.20.0");
    expect(scope.getState($updateVersion)).toBe("0.20.0");
  });

  it("is not there while nothing was found", async () => {
    const { scope, open } = await setup();
    expect(open()).toBe(false);
    expect(scope.getState($installFailed)).toBe(false);
  });

  it("shows a version found while the window is open", async () => {
    const { scope, open } = await setup();
    await allSettled(updateFound, { scope, params: "0.20.0" });
    expect(open()).toBe(true);
  });

  it("Later hides it until a newer version is found", async () => {
    const { scope, open } = await setup({ found: "0.20.0" });
    await allSettled(updateLater, { scope });
    expect(open()).toBe(false);
    await allSettled(updateFound, { scope, params: "0.20.0" });
    expect(open()).toBe(false);
    await allSettled(updateFound, { scope, params: "0.20.1" });
    expect(open()).toBe(true);
  });

  it("in the Store build Later hides it for a week: the Store may name the installed version, the same for every update", async () => {
    const { scope, open } = await setup({ found: "0.19.3.0", store: true });
    await allSettled(updateLater, { scope });
    expect(open()).toBe(false);
    await allSettled(minuteTicked, { scope, params: new Date(2026, 11, 15, 23) });
    expect(open()).toBe(false);
    await allSettled(minuteTicked, { scope, params: new Date(2026, 11, 16, 0, 1) });
    expect(open()).toBe(true);
    await allSettled(updateLater, { scope });
    expect(open()).toBe(false);
  });

  it("outside the Store build the version put off does not come back with time", async () => {
    const { scope, open } = await setup({ found: "0.20.0" });
    await allSettled(updateLater, { scope });
    await allSettled(minuteTicked, { scope, params: new Date(2027, 11, 9, 12) });
    expect(open()).toBe(false);
  });

  it("waits while the card asked for from the Ctrl+K menu is on screen", async () => {
    const { scope, open } = await setup({ found: "0.20.0" });
    await allSettled(welcomeRequested, { scope });
    expect(open()).toBe(false);
    await allSettled(welcomeClosed, { scope });
    expect(open()).toBe(true);
  });

  it("takes the corner from a first-start card left open since an earlier run", async () => {
    const scope = fork({ values: [[$welcomeOpen, true]], handlers: [[readUpdateFx, async () => "0.20.0"]] });
    await allSettled(updateWanted, { scope });
    expect(scope.getState($offeredUpdate)).toBe("0.20.0");
  });

  it("goes away when the release it offered is taken back", async () => {
    const { scope, open } = await setup({ found: "0.20.0" });
    await allSettled(updateFound, { scope, params: null });
    expect(open()).toBe(false);
  });

  it("goes away when the window asks again and the release it offered was taken back meanwhile", async () => {
    let found: string | null = "0.20.0";
    const scope = fork({ handlers: [[readUpdateFx, async () => found], [readNotInstalledFx, async () => null]] });
    await allSettled(updateWanted, { scope });
    expect(scope.getState($updateVersion)).toBe("0.20.0");
    await allSettled(updateFound, { scope, params: "0.20.0" });
    found = null;
    await allSettled(updateWanted, { scope });
    expect(scope.getState($updateVersion)).toBeNull();
  });

  it("an answer to the window's question older than a find that came meanwhile changes nothing", async () => {
    let answer = (_found: string | null) => {};
    const scope = fork({
      handlers: [
        [readUpdateFx, () => new Promise<string | null>((resolve) => (answer = resolve))],
        [readNotInstalledFx, async () => null],
      ],
    });
    const asked = allSettled(updateWanted, { scope });
    const foundMeanwhile = allSettled(updateFound, { scope, params: "0.20.1" });
    answer(null);
    await Promise.all([asked, foundMeanwhile]);
    expect(scope.getState($updateVersion)).toBe("0.20.1");
  });

  it("waits while the statistics notice is on screen, and shows once it is answered", async () => {
    const { scope, open } = await setup();
    await allSettled(checkNoticeFx, { scope });
    await allSettled(updateFound, { scope, params: "0.20.0" });
    expect(open()).toBe(false);
    await allSettled(noticeKept, { scope });
    expect(scope.getState($offeredUpdate)).toBe("0.20.0");
  });

  it("Update and restart installs the found version", async () => {
    const { scope, installs } = await setup({ found: "0.20.0" });
    await allSettled(updateInstallClicked, { scope });
    expect(installs).toHaveLength(1);
    expect(scope.getState($installFailed)).toBe(false);
  });

  it("an update that did not install while this run was open says so once the check made right after it answers", async () => {
    let notInstalled: NotInstalled = null;
    const scope = fork({
      handlers: [
        [readUpdateFx, async () => null],
        [readNotInstalledFx, async () => notInstalled],
        [checkNoticeFx, async () => true],
      ],
    });
    await allSettled(welcomeClosed, { scope });
    await allSettled(updateWanted, { scope });
    notInstalled = "declined";
    await allSettled(updateFound, { scope, params: "0.20.0" });
    expect(scope.getState($notInstalled)).toBe("declined");
  });

  it("an update started before this run that did not install says so until it is tried again", async () => {
    expect((await setup({ found: "0.20.0" })).scope.getState($notInstalled)).toBeNull();
    expect((await setup({ found: "0.20.0", notInstalled: "failed" })).scope.getState($notInstalled)).toBe("failed");
    const { scope } = await setup({ found: "0.20.0", notInstalled: "declined" });
    expect(scope.getState($notInstalled)).toBe("declined");
    await allSettled(updateInstallClicked, { scope });
    expect(scope.getState($notInstalled)).toBeNull();
  });

  it("stays while the update installs: neither the Ctrl+K card nor a check that finds nothing takes it away", async () => {
    let finish = () => {};
    const { scope } = await setup({ found: "0.20.0", install: () => new Promise<void>((done) => (finish = done)) });
    const installed = allSettled(updateInstallClicked, { scope });
    void allSettled(welcomeRequested, { scope });
    void allSettled(updateFound, { scope, params: null });
    expect(scope.getState($offeredUpdate)).toBe("0.20.0");
    finish();
    await installed;
  });

  it("stays while the update installs when the window asks again and the release was taken back meanwhile", async () => {
    let found: string | null = "0.20.0";
    let finish = () => {};
    const scope = fork({
      handlers: [
        [readUpdateFx, async () => found],
        [readNotInstalledFx, async () => null],
        [checkNoticeFx, async () => true],
        [installUpdateFx, () => new Promise<void>((done) => (finish = done))],
      ],
    });
    await allSettled(welcomeClosed, { scope });
    await allSettled(updateWanted, { scope });
    const installed = allSettled(updateInstallClicked, { scope });
    found = null;
    void allSettled(updateWanted, { scope });
    await new Promise((settled) => setTimeout(settled, 0));
    expect(scope.getState($offeredUpdate)).toBe("0.20.0");
    finish();
    await installed;
  });

  it("an update that did not install says nothing more once it was tried again in this run, also after that try fails", async () => {
    let fail = () => {};
    const { scope } = await setup({
      found: "0.20.0",
      notInstalled: "declined",
      install: () => new Promise<void>((_, failed) => (fail = () => failed(new Error("download failed")))),
    });
    const tried = allSettled(updateInstallClicked, { scope });
    void allSettled(updateFound, { scope, params: "0.20.0" });
    await new Promise((settled) => setTimeout(settled, 0));
    expect(scope.getState($notInstalled)).toBeNull();
    fail();
    await tried;
    await allSettled(updateFound, { scope, params: "0.20.0" });
    expect(scope.getState($notInstalled)).toBeNull();
  });

  it("a failed install says so and can be tried again", async () => {
    let fail = true;
    const { scope, installs, open } = await setup({
      found: "0.20.0",
      install: async () => {
        if (fail) throw new Error("download failed");
      },
    });
    await allSettled(updateInstallClicked, { scope });
    expect(scope.getState($installFailed)).toBe(true);
    expect(logError).toHaveBeenCalledWith("update failed", expect.any(Error));
    expect(open()).toBe(true);
    fail = false;
    await allSettled(updateInstallClicked, { scope });
    expect(installs).toHaveLength(2);
    expect(scope.getState($installFailed)).toBe(false);
  });
});

describe("a failed install, then a newer version", () => {
  it("the failure belongs to the version that failed: a newer one found since was never tried", async () => {
    const { scope } = await setup({
      found: "0.20.0",
      install: async () => {
        throw new Error("download failed");
      },
    });
    await allSettled(updateInstallClicked, { scope });
    expect(scope.getState($installFailed)).toBe(true);
    await allSettled(updateFound, { scope, params: "0.20.1" });
    expect(scope.getState($installFailed)).toBe(false);
  });
});

describe("a try that did not install, then a newer version", () => {
  it("the card of the newer version does not say the install failed", async () => {
    const { scope } = await setup({
      found: "0.20.0",
      install: async () => {
        throw new Error("download failed");
      },
    });
    await allSettled(updateInstallClicked, { scope });
    expect(scope.getState($installFailed)).toBe(true);
    await allSettled(updateLater, { scope });
    await allSettled(updateFound, { scope, params: "0.20.1" });
    expect(scope.getState($offeredUpdate)).toBe("0.20.1");
    expect(scope.getState($installFailed)).toBe(false);
  });

  it("the card of the newer version does not say Windows was refused the rights for the older one", async () => {
    // Rust names the problem only for the version it found (updater.rs, NotInstalled::problem)
    let found: string | null = "0.20.0";
    const scope = fork({
      handlers: [
        [readUpdateFx, async () => found],
        [readNotInstalledFx, async () => (found === "0.20.0" ? "declined" : null)],
        [checkNoticeFx, async () => true],
      ],
    });
    await allSettled(welcomeClosed, { scope });
    await allSettled(updateWanted, { scope });
    expect(scope.getState($notInstalled)).toBe("declined");
    await allSettled(updateLater, { scope });
    found = "0.20.1";
    await allSettled(updateFound, { scope, params: "0.20.1" });
    expect(scope.getState($offeredUpdate)).toBe("0.20.1");
    expect(scope.getState($notInstalled)).toBeNull();
  });
});

describe("Later after a restart", () => {
  const restart = async (stored: Record<string, string>, found: string | null = "0.20.0") => {
    vi.resetModules();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored[k] ?? null,
      setItem: (k: string, v: string) => void (stored[k] = v),
    });
    const model = await import("./update");
    const welcome = await import("./welcome");
    const scope = fork({ handlers: [[model.readUpdateFx, async () => found]] });
    await allSettled(welcome.welcomeClosed, { scope });
    await allSettled(model.updateWanted, { scope });
    return { model, scope };
  };

  it("keeps the version put off", async () => {
    const stored: Record<string, string> = {};
    const { model } = await restart(stored);
    model.updateFound("0.20.0");
    model.updateLater();
    expect(stored["calm.updateLater"]).toBe('"0.20.0"');
    const after = await restart(stored);
    expect(after.scope.getState(after.model.$offeredUpdate)).toBeNull();
    vi.unstubAllGlobals();
  });

  it.each([
    ['"2026-12-09"', null],
    ['"2026-12-02"', "0.19.3.0"],
    ['"2030-01-01"', "0.19.3.0"],
    ["42", "0.19.3.0"],
    ["null", "0.19.3.0"],
  ])("in the Store build the day it was put off is kept: %s", async (day, offered) => {
    const { model, scope } = await restart({ "calm.updateLater": '"0.19.3.0"', "calm.updateLaterDay": day }, "0.19.3.0");
    await allSettled((await import("./view")).minuteTicked, { scope, params: new Date(2026, 11, 9, 12) });
    await allSettled((await import("./store-build")).$storeBuild, { scope, params: true });
    expect(scope.getState(model.$offeredUpdate)).toBe(offered);
    vi.unstubAllGlobals();
  });

  it("the day of Later is written down", async () => {
    const stored: Record<string, string> = {};
    const { model } = await restart(stored);
    (await import("./view")).minuteTicked(new Date(2026, 11, 9, 12));
    model.updateFound("0.19.3.0");
    model.updateLater();
    expect(stored["calm.updateLaterDay"]).toBe('"2026-12-09"');
    vi.unstubAllGlobals();
  });

  it("a stored value that is not a version hides nothing", async () => {
    const { model, scope } = await restart({ "calm.updateLater": "42" });
    expect(scope.getState(model.$offeredUpdate)).toBe("0.20.0");
    vi.unstubAllGlobals();
  });

  it("offers nothing while nothing was found, whatever was put off", async () => {
    const { model, scope } = await restart({ "calm.updateLater": '"0.19.9"' }, null);
    expect(scope.getState(model.$offeredUpdate)).toBeNull();
    vi.unstubAllGlobals();
  });
});
