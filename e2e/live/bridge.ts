import { afterAll, beforeEach, type TestContext } from "vitest";
import { directGoogle } from "./direct";
import { calendarOf, fenced, type GoogleCall, type Scope } from "./fence";
import { limitOf } from "./limits";

type Answer = { ok: unknown } | { error: unknown };
type Send = (call: GoogleCall) => Promise<unknown>;

const env = (name: string): string | undefined => (import.meta.env[name] as string | undefined) || undefined;

const setting = (name: string): string => {
  const value = env(name);
  if (!value) throw new Error(`set ${name}: see docs/regression.md, "Live Google checks"`);
  return value;
};

export const scope: Scope = {
  account: setting("CALM_LIVE_ACCOUNT").trim().toLowerCase(),
  calendars: new Set(),
  guests: new Set((env("CALM_LIVE_GUESTS") ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean)),
  events: new Set(),
};

const throughApp = async (): Promise<Send> => {
  const { chromium } = await import("@playwright/test");
  const port = env("CALM_LIVE_CDP_PORT") ?? "9360";
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  afterAll(() => browser.close());
  const app = browser.contexts().flatMap((c) => c.pages()).find((p) => !new URL(p.url()).searchParams.has("window"));
  if (!app) throw new Error(`no main window of the app behind port ${port}`);
  return async (call) => {
    const answer = (await app.evaluate(
      (args) =>
        (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__
          .invoke("google_request", args)
          .then((ok) => ({ ok }), (error: unknown) => ({ error })),
      call,
    )) as Answer;
    if ("error" in answer) throw answer.error;
    return answer.ok;
  };
};

const refreshToken = env("CALM_LIVE_REFRESH_TOKEN");
const send: Send = refreshToken
  ? directGoogle({ clientId: setting("CALM_GOOGLE_CLIENT_ID"), clientSecret: setting("CALM_GOOGLE_CLIENT_SECRET"), refreshToken })
  : await throughApp();

let check: TestContext["task"] | undefined;
beforeEach(({ task }) => {
  check = task;
});

const refusalNoted = (e: unknown): never => {
  const refused = limitOf(e);
  if (check && refused) check.meta.refused = refused;
  throw e;
};

export const google = async <T>(call: GoogleCall): Promise<T> => {
  const sent = fenced(call, scope);
  const answer = (await send(sent).catch(refusalNoted)) as { id?: string } | null;
  if (sent.method === "POST" && calendarOf(sent.path) && answer?.id) scope.events.add(answer.id);
  return answer as T;
};

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: (cmd: string, args: GoogleCall) => (cmd === "google_request" ? google(args) : Promise.resolve(undefined)),
  transformCallback: () => 0,
  unregisterCallback: () => {},
};
