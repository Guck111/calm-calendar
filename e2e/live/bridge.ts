import { afterAll, beforeEach, type TestContext } from "vitest";
import { mineOn } from "@/shared/api/mine.test-utils";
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
  others: new Map(),
  readOnly: new Set(),
};

/** only the build has the sign-ins of all test accounts: a token in CI is of one */
export const hasAllAccounts = !env("CALM_LIVE_REFRESH_TOKEN");

/** The computer of a check: what Rust answers beside Google. Nothing here is asked of the real app, a sign-out least of all */
export const computer = {
  accounts: [] as string[],
  /** mine.db */
  disk: new Map<string, string>(),
  isOnline: true,
  /** The zone Google answers a read of events in; without it, the one of the calendar
   *  (developers.google.com/workspace/calendar/api/v3/reference/events/get, timeZone) */
  zone: undefined as string | undefined,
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

/** as the app asks: through the network of the computer of the check */
const throughNetwork = async (call: GoogleCall): Promise<unknown> => {
  if (!computer.isOnline) throw { kind: "network", message: "the network of the check is off" };
  const isRead = call.method.toUpperCase() === "GET" && calendarOf(call.path) !== undefined;
  return google(isRead && computer.zone ? { ...call, query: [...(call.query ?? []), ["timeZone", computer.zone]] } : call);
};
const mine = mineOn(computer.disk);
const COMMANDS: Record<string, (args: never) => unknown> = {
  google_request: throughNetwork,
  auth_status: () => ({ client_source: "file", accounts: computer.accounts.map((email) => ({ email, signed_in: true, features: [] })) }),
  mine_read: mine.mineRead,
  mine_write: ({ put, remove }: { put: [string, string][]; remove: string[] }) => mine.mineWrite(put, remove),
  sign_out: ({ account }: { account?: string }) => void (computer.accounts = computer.accounts.filter((email) => account && email !== account)),
};

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: async (cmd: string, args: unknown) => COMMANDS[cmd]?.(args as never),
  transformCallback: () => 0,
  unregisterCallback: () => {},
};
