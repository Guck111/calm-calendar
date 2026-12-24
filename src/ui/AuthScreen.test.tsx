// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { allSettled, fork, type Scope } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $authError, $editingClient, $status, $statusError, calendarAccessClosed, saveClientFx, signInFx } from "@/model/auth";
import { $statsNoticeOpen, noticeKept, noticeTurnedOff } from "@/model/stats-notice";
import type { AuthStatus } from "@/shared/api/types";
import { setLang } from "@/shared/i18n";
import { renderIn } from "./app-scope.test-utils";
import { AuthScreen } from "./AuthScreen";

const mocks = vi.hoisted(() => ({
  readSettings: vi.fn(async () => ({ usage_stats: false })),
  setUsageStats: vi.fn(async (_on: boolean, _from: string) => {}),
}));
vi.mock("@/shared/lib/glass", () => ({ readSettings: mocks.readSettings }));
vi.mock("@/shared/telemetry", async (real) => ({
  ...(await real<object>()),
  setUsageStats: mocks.setUsageStats,
  readStatsNotice: async () => false,
  answerStatsNotice: async () => {},
}));

// jsdom has no layout and no scrolling
Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 11, 12));
  setLang("en");
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.readSettings.mockReset().mockImplementation(async () => ({ usage_stats: false }));
  vi.useRealTimers();
  setLang("ru");
});

const status = (clientSource: AuthStatus["clientSource"]): AuthStatus => ({ clientSource, accounts: [] });

const show = async ({
  source = "build" as AuthStatus["clientSource"] | null,
  error = null as string | null,
  save = vi.fn(async (_c: { clientId: string; clientSecret: string }) => {}),
  signIn = vi.fn(async () => "me@example.com"),
  updateNotice = false,
} = {}) => {
  const scope: Scope = fork({
    values: [[$status, source ? status(source) : null], [$authError, error], [$statsNoticeOpen, updateNotice]] as never,
    handlers: [[saveClientFx, save], [signInFx, signIn]] as never,
  });
  // $needsClient follows $status updates: set it as an update, not as a starting value
  if (source) await allSettled($status, { scope, params: status(source) });
  const view = renderIn(scope, <AuthScreen />);
  return { scope, save, signIn, view };
};

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const clientId = () => screen.getByRole("textbox", { name: "Client ID or JSON" }) as HTMLTextAreaElement;
const secret = () => screen.queryByLabelText("Client secret") as HTMLInputElement | null;

describe("before the status is known", () => {
  it("shows nothing", async () => {
    const { view } = await show({ source: null });
    expect(view.container.innerHTML).toBe("");
  });
});

it("a list of accounts that was not read is named on the sign-in card, the reason of a failed sign-in before it", async () => {
  const { scope } = await show();
  await act(async () => void (await allSettled($statusError, { scope, params: "The list is locked" })));
  expect(screen.getByText("The list is locked")).toBeTruthy();
  await act(async () => void (await allSettled($authError, { scope, params: "Access denied" })));
  expect(screen.getByText("Access denied")).toBeTruthy();
  expect(screen.queryByText("The list is locked")).toBeNull();
});

describe("the sign-in panel of the preview", () => {
  const panel = async (source: AuthStatus["clientSource"]) => {
    const scope = fork({ values: [[$status, status(source)]] as never });
    await allSettled($status, { scope, params: status(source) });
    renderIn(scope, <AuthScreen compact />);
    return scope;
  };

  it("leaves it to the bar above the calendar to say that the accounts were not read", async () => {
    const scope = await panel("build");
    await act(async () => void (await allSettled($statusError, { scope, params: "The list is locked" })));
    expect(screen.queryByText("The list is locked")).toBeNull();
  });

  it("has the button without the name of the app", async () => {
    await panel("build");
    expect(button("Sign in with Google")).toBeTruthy();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("without a client has one button that opens the client form", async () => {
    const scope = await panel("none");
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(button("Connect to Google"));
    expect(scope.getState($editingClient)).toBe(true);
  });
});

describe("usage statistics on the sign-in screen", () => {
  const line = () => screen.queryByText(/The app sends anonymous usage statistics, for example whether sign-in worked, .* the codes of failed operations with the place in the code .* Never the error text and nothing from your calendar or account. Turning it off sends one last message that says so./);
  const sending = () => mocks.readSettings.mockResolvedValueOnce({ usage_stats: true });

  it("says that statistics are sent and turns them off right there: Settings are not reachable before sign-in", async () => {
    sending();
    await show();
    await act(async () => {});
    expect(line()).toBeTruthy();
    fireEvent.click(button("Turn off"));
    expect(mocks.setUsageStats).toHaveBeenCalledWith(false, "sign_in");
    expect(line()).toBeNull();
    await act(async () => {});
    expect(line()).toBeNull();
  });

  it("a failure to turn them off brings the line back", async () => {
    sending();
    mocks.setUsageStats.mockRejectedValueOnce(new Error("disk"));
    await show();
    await act(async () => {});
    fireEvent.click(button("Turn off"));
    await act(async () => {});
    expect(line()).toBeTruthy();
  });

  it("says nothing when statistics are off or there is no app behind the page", async () => {
    await show();
    await act(async () => {});
    expect(line()).toBeNull();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
  });

  it("says nothing while the notice about the update is on screen: it tells the same and asks for an answer", async () => {
    sending();
    await show({ updateNotice: true });
    await act(async () => {});
    expect(line()).toBeNull();
  });

  it("is gone once the notice turned statistics off, and back once the notice kept them on", async () => {
    const settings = { usage_stats: true };
    mocks.readSettings.mockImplementation(async () => ({ ...settings }));
    const off = await show({ updateNotice: true });
    await act(async () => {});
    settings.usage_stats = false;
    await act(() => allSettled(noticeTurnedOff, { scope: off.scope }));
    await act(async () => {});
    expect(mocks.setUsageStats).toHaveBeenCalledWith(false, "notice");
    expect(line()).toBeNull();
    cleanup();
    settings.usage_stats = true;
    const kept = await show({ updateNotice: true });
    await act(async () => {});
    await act(() => allSettled(noticeKept, { scope: kept.scope }));
    await act(async () => {});
    expect(line()).toBeTruthy();
  });

  it("stays gone after the notice turned statistics off, however late a slower read of the settings answers", async () => {
    const answers: ((settings: { usage_stats: boolean }) => void)[] = [];
    mocks.readSettings.mockImplementation(() => new Promise((answer) => answers.push(answer)));
    const { scope } = await show({ updateNotice: true });
    await act(() => allSettled(noticeTurnedOff, { scope }));
    await act(async () => answers.at(-1)?.({ usage_stats: false }));
    await act(async () => answers.slice(0, -1).forEach((answer) => answer({ usage_stats: true })));
    expect(line()).toBeNull();
  });

  it("stays gone when a read started before the notice came answers after the notice turned statistics off", async () => {
    const answers: ((settings: { usage_stats: boolean }) => void)[] = [];
    mocks.readSettings.mockImplementation(() => new Promise((answer) => answers.push(answer)));
    const { scope } = await show();
    await act(() => allSettled($statsNoticeOpen, { scope, params: true }));
    await act(() => allSettled(noticeTurnedOff, { scope }));
    await act(async () => answers.at(-1)?.({ usage_stats: false }));
    await act(async () => answers.slice(0, -1).forEach((answer) => answer({ usage_stats: true })));
    expect(answers.length).toBeGreaterThan(1);
    expect(line()).toBeNull();
  });

  it("is not on the form for the OAuth client", async () => {
    sending();
    await show({ source: "none" });
    await act(async () => {});
    expect(line()).toBeNull();
  });
});

describe("sign-in", () => {
  it("the app's name, its logo and the button", async () => {
    const { view } = await show();
    expect(screen.getByRole("heading", { name: "Calm Calendar" })).toBeTruthy();
    expect(view.container.querySelector("img")?.getAttribute("src")).toMatch(/mark\.svg$/);
    expect(screen.getByText("An ad-free calendar. Sign in to Google to see your events.")).toBeTruthy();
    expect(button("Sign in with Google").className).toContain("primary");
    expect(view.container.querySelector("[class*=error]")).toBeNull();
  });

  it("signing in waits for the browser, with a hint and a way out", async () => {
    let finish = () => {};
    const { signIn } = await show({ source: "file", signIn: vi.fn(() => new Promise<string>((r) => (finish = () => r("me@example.com")))) });
    expect(screen.queryByText(/If no tab opened/)).toBeNull();
    fireEvent.click(button("Sign in with Google"));
    expect(signIn).toHaveBeenCalledTimes(1);
    const waiting = button("Finish signing in in your browser…");
    expect(waiting.disabled).toBe(true);
    expect(screen.getByText("If no tab opened, check whether the browser is minimized.")).toBeTruthy();
    expect(button("Open the sign-in page again").parentElement?.className).toContain("center");
    expect(screen.queryByRole("button", { name: "Change OAuth client" })).toBeNull();
    await act(async () => finish());
    expect(button("Sign in with Google").disabled).toBe(false);
  });

  it("the focus goes from Sign in with Google to the way out beside it, and comes back after Cancel", async () => {
    let end = (_e: unknown) => {};
    await show({ source: "file", signIn: vi.fn(() => new Promise<string>((_, reject) => (end = reject))) });
    button("Sign in with Google").focus();
    await act(async () => fireEvent.click(button("Sign in with Google")));
    expect(document.activeElement).toBe(button("Open the sign-in page again"));
    await act(async () => end({ kind: "cancelled", message: "cancelled" }));
    expect(document.activeElement).toBe(button("Sign in with Google"));
  });

  it("Try again on the calendar access screen hands the focus to the way out of the new sign-in", async () => {
    const signIn = vi
      .fn(() => new Promise<string>(() => {}))
      .mockRejectedValueOnce({ kind: "missing_scope", message: "Calendar access was not granted" });
    await show({ signIn });
    await act(async () => fireEvent.click(button("Sign in with Google")));
    button("Try again").focus();
    await act(async () => fireEvent.click(button("Try again")));
    expect(document.activeElement).toBe(button("Open the sign-in page again"));
  });

  it("the sign-in that Try again started gives the focus back to Sign in with Google when it ends", async () => {
    let end = (_e: unknown) => {};
    const signIn = vi
      .fn(() => new Promise<string>((_, reject) => (end = reject)))
      .mockRejectedValueOnce({ kind: "missing_scope", message: "Calendar access was not granted" });
    await show({ signIn });
    await act(async () => fireEvent.click(button("Sign in with Google")));
    button("Try again").focus();
    await act(async () => fireEvent.click(button("Try again")));
    await act(async () => end({ kind: "cancelled", message: "cancelled" }));
    expect(document.activeElement).toBe(button("Sign in with Google"));
  });

  it("the cross of the calendar access screen gives the focus to Sign in with Google, which comes back", async () => {
    const signIn = vi.fn(async () => Promise.reject({ kind: "missing_scope", message: "Calendar access was not granted" }));
    await show({ signIn });
    await act(async () => fireEvent.click(button("Sign in with Google")));
    button("Close").focus();
    await act(async () => fireEvent.click(button("Close")));
    expect(document.activeElement).toBe(button("Sign in with Google"));
  });

  it("the calendar access screen that goes away while the keyboard is elsewhere leaves the focus there", async () => {
    const signIn = vi.fn(async () => Promise.reject({ kind: "missing_scope", message: "Calendar access was not granted" }));
    const { scope } = await show({ signIn });
    await act(async () => fireEvent.click(button("Sign in with Google")));
    const elsewhere = document.body.appendChild(document.createElement("input"));
    elsewhere.focus();
    await act(() => allSettled(calendarAccessClosed, { scope }));
    expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeTruthy();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("an error is shown above the button", async () => {
    await show({ error: "Sign-in timed out" });
    expect(screen.getByRole("alert").textContent).toBe("Sign-in timed out");
  });

  it("calendar boxes not ticked: says what to tick instead of an error line, and Try again signs in again", async () => {
    const signIn = vi
      .fn(async () => "me@example.com")
      .mockRejectedValueOnce({ kind: "missing_scope", message: "Calendar access was not granted. Sign in again and tick both calendar boxes" });
    await show({ signIn });
    await act(async () => fireEvent.click(button("Sign in with Google")));
    expect(screen.getByRole("heading", { name: "Calendar access not granted" })).toBeTruthy();
    expect(screen.getByText(/tick these two boxes/)).toBeTruthy();
    expect(screen.queryByText(/Calendar access was not granted/)).toBeNull();
    // the Sign in button the keyboard was on is gone: the focus goes to its replacement
    expect(document.activeElement).toBe(button("Try again"));

    await act(async () => fireEvent.click(button("Try again")));
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("heading", { name: "Calendar access not granted" })).toBeNull();
  });

  it("a personal build's own client can be changed; a built-in one can't", async () => {
    await show({ source: "file" });
    fireEvent.click(button("Change OAuth client"));
    expect(screen.getByRole("heading", { name: "Connect to Google" })).toBeTruthy();
    fireEvent.click(button("Cancel"));
    expect(button("Sign in with Google")).toBeTruthy();
    cleanup();
    await show({ source: "build" });
    expect(screen.queryByRole("button", { name: "Change OAuth client" })).toBeNull();
  });
});

describe("OAuth client form", () => {
  it("without a client it asks for one: the ID line has the focus, Save waits for text", async () => {
    await show({ source: "none" });
    expect(screen.getByRole("heading", { name: "Connect to Google" })).toBeTruthy();
    expect(document.activeElement).toBe(clientId());
    expect(clientId().placeholder).toBe("1234567890-abc.apps.googleusercontent.com");
    expect(clientId().getAttribute("spellcheck")).toBe("false");
    expect(clientId().rows).toBe(2);
    expect(secret()?.type).toBe("password");
    expect(button("Save").disabled).toBe(true);
    fireEvent.change(clientId(), { target: { value: "   " } });
    expect(button("Save").disabled).toBe(true);
    // the first start has no client to go back to
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("Save sends the ID and the secret", async () => {
    const { save } = await show({ source: "none" });
    fireEvent.change(clientId(), { target: { value: "123.apps.googleusercontent.com" } });
    fireEvent.change(secret() as HTMLInputElement, { target: { value: "s3cret" } });
    expect(fireEvent.submit(clientId().closest("form") as HTMLFormElement)).toBe(false);
    expect(save).toHaveBeenCalledWith({ clientId: "123.apps.googleusercontent.com", clientSecret: "s3cret" });
  });

  it("a pasted JSON file needs no separate secret and gets a taller field", async () => {
    await show({ source: "none" });
    fireEvent.change(clientId(), { target: { value: '  {"installed": {}}' } });
    expect(secret()).toBeNull();
    expect(clientId().rows).toBe(6);
  });

  it("while saving Save is locked; an error is shown", async () => {
    await show({ source: "none", error: "Not a client ID", save: vi.fn(() => new Promise<void>(() => {})) });
    expect(screen.getByRole("alert").textContent).toBe("Not a client ID");
    fireEvent.change(clientId(), { target: { value: "123" } });
    fireEvent.click(button("Save"));
    await act(async () => {});
    expect(button("Save").disabled).toBe(true);
  });
});

describe("client form details", () => {
  it("the secret is not spell-checked; Save opens up once there is an ID; no error line without an error", async () => {
    const { view } = await show({ source: "none" });
    expect(secret()?.getAttribute("spellcheck")).toBe("false");
    expect(view.container.querySelector("[class*=error]")).toBeNull();
    fireEvent.change(clientId(), { target: { value: "123" } });
    expect(button("Save").disabled).toBe(false);
    fireEvent.click(button("Save"));
  });
});
