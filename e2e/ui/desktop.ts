// The app as a person has it on the computer, for tests of whole journeys: several windows that hear each other, Quit in the
// tray and a start after it, and a Google that stays while the app is closed.
// The pages take the place of the Tauri windows (window.__TAURI_INTERNALS__). Google is the mock of src/shared/api/mock.ts
// in a page of its own, so a closed or reloaded window forgets nothing there.
import type { Page } from "@playwright/test";
import { appReady, expect, setup, test as base } from "./fixtures";

export const ME = "me@example.com";
export const WORK = "work@example.com";

type Json = Record<string, unknown>;
export type GoogleEvent = Json & { id: string; summary?: string; status?: string; start: { dateTime?: string; date?: string } };
type Request = { account: string; method: string; path: string; query?: [string, string][]; body?: Json; refused?: true };
type Answer = { value?: unknown; error?: unknown };
type Listener = { page: Page; event: string; handler: number };

/** what Playwright says of a page that was reloaded while it was asked */
const RELOADED = "Execution context was destroyed";
const NO_NETWORK = { kind: "network", message: "test: no network" };
const BUSY = { kind: "google", message: "503: Backend Error" };
const TOO_MANY = { kind: "google", message: "403: Rate Limit Exceeded", reason: "rateLimitExceeded" };
/** What a window gets for a read of a calendar while Google wants a pause: Rust does not ask for a list at all, and says the
 *  same of another read Google refused (for_window in src-tauri/src/google.rs) */
const PAUSED = { kind: "paused", message: "test: Google asked the app to wait", retryIn: 1000 };
/** how long the app waits for its pages at Quit: SEND_LIMIT in src-tauri/src/quit.rs */
const QUIT_LIMIT = 5000;

/** What Rust answers when nothing special happens. A command that is not here fails the test: it has to be added */
const RUST: Record<string, unknown> = {
  // the pages of this desktop listen from their start: nothing is asked of one that is not there
  take_held: [],
  windows_languages: ["en-GB"],
  first_run: false,
  get_settings: {},
  get_desktop: { widget: { visible: false, on_top: false }, autostart: false },
  demo_generation: 0,
  demo_read: [0, null, 0],
  demo_clear: null,
  store_rating_available: false,
  update_found: null,
  update_not_installed: null,
  stats_notice: false,
  get_alerts: [],
  "plugin:window|scale_factor": 1,
  "plugin:window|outer_position": { x: 0, y: 0 },
  "plugin:window|outer_size": { width: 380, height: 560 },
  "plugin:window|inner_size": { width: 380, height: 560 },
};
const DONE_BY_RUST = new Set([
  "hide_quick", "log_message", "schedule_reminders", "set_language", "set_solid_main", "set_tray_icon", "track",
  "plugin:window|current_monitor", "plugin:window|set_size", "plugin:window|set_theme",
]);
/** answered by the mock; which accounts there are, whether they are signed in and what lies in mine.db the computer knows
 *  without a network */
const MOCKED = new Set(["auth_status", "sign_in", "sign_in_cancel", "sign_out", "fetch_feed", "mine_read", "mine_write"]);
const NEEDS_NETWORK = new Set(["sign_in", "fetch_feed"]);

/** Runs in every window before its own scripts */
const asTauri = () => {
  const label = new URLSearchParams(location.search).get("window") ?? "main";
  const callbacks = new Map<number, (data: unknown) => void>();
  let last = 0;
  const { calmDesktop } = window as unknown as { calmDesktop: (command: string, args: unknown) => Promise<Answer> };
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
      transformCallback: (callback: (data: unknown) => void) => {
        callbacks.set(++last, callback);
        return last;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      runCallback: (id: number, data: unknown) => callbacks.get(id)?.(data),
      invoke: async (command: string, args: unknown = {}) => {
        // as Tauri: only what JSON keeps gets through
        const { value, error } = await calmDesktop(command, JSON.parse(JSON.stringify(args)));
        if (error) throw error;
        return value;
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (_event: string, id: number) => callbacks.delete(id) },
  });
};

export class Desktop {
  private windows: Page[] = [];
  private shownTold = 0;
  private listeners: Listener[] = [];
  private quitting?: { waitsFor: Set<Page>; settled: () => void };
  private held: { fits: (r: Request) => boolean; until: Promise<void> }[] = [];
  /** every request that reached Google, one it refused too, in the order they came */
  readonly taken: Request[] = [];
  /** what no journey may bring: the test fails at its end */
  readonly problems: string[] = [];
  /** no network: nothing reaches Google */
  offline = false;
  /** Google does what these requests ask for, and the network goes before its answer comes */
  answerLost: (r: Request) => boolean = () => false;
  /** accounts Google is busy for: it answers none of their requests */
  readonly silent = new Set<string>();
  /** accounts whose requests to the calendars Google refuses for being too many */
  readonly limited = new Set<string>();

  constructor(private google: Page, private newPage: () => Promise<Page>) {}

  // --- the windows ---

  /** @returns at once, while the window still reads what it shows */
  async start(window?: "widget" | "quick"): Promise<Page> {
    const page = await this.newPage();
    this.windows.push(page);
    await page.goto(window ? `/?window=${window}` : "/");
    return page;
  }

  /** @returns once the window has read what it shows and sent what waited from the time before */
  async open(window?: "widget" | "quick"): Promise<Page> {
    const page = await this.start(window);
    if (!window) await appReady(page);
    if (window === "widget") await this.tellShown();
    await this.quiet();
    return page;
  }

  /** Quit in the tray: the pages are asked to send what waits, and the app ends once all of them have, or the time is up */
  async quit(): Promise<void> {
    let settled = () => {};
    const answered = new Promise<void>((done) => (settled = done));
    this.quitting = { waitsFor: new Set(this.windows), settled };
    await this.emit("quit-asked");
    const inTime = await Promise.race([answered.then(() => true), new Promise((done) => setTimeout(done, QUIT_LIMIT))]);
    if (!inTime) this.problems.push("a window did not answer Quit in time");
    this.quitting = undefined;
    await this.end();
  }

  /** The app is gone at once: the end of a Windows session, the task manager */
  async end(): Promise<void> {
    this.listeners = [];
    await Promise.all(this.windows.splice(0).map((page) => page.close()));
  }

  // --- Google ---

  /** Google is slow: such requests get to it, and are answered, once the returned function is called */
  hold(fits: (r: Request) => boolean): () => void {
    let release = () => {};
    const entry = { fits, until: new Promise<void>((done) => (release = done)) };
    this.held.push(entry);
    return () => {
      this.held = this.held.filter((h) => h !== entry);
      release();
    };
  }

  /** how many requests are held now */
  waiting = 0;

  /** the changes Google was asked for, as "DELETE p1"; with the calendar when it matters use `taken` */
  writes(of = this.changes()): string[] {
    return of.map((r) => `${r.method} ${eventIdOf(r) || "new"}`);
  }

  changes(): Request[] {
    return this.taken.filter(isWrite);
  }

  /** what Google refused of an event, a read before its change too */
  refusals(id: string): Request[] {
    return this.taken.filter((r) => r.refused && eventIdOf(r) === id);
  }

  /** the changes Google made, without those it refused */
  accepted(): Request[] {
    return this.changes().filter((r) => !r.refused);
  }

  /** what Google has in a calendar in the two weeks from Monday 9 November */
  async events(calendar: string): Promise<GoogleEvent[]> {
    const query = [["timeMin", "2026-11-09T00:00:00.000Z"], ["timeMax", "2026-11-23T00:00:00.000Z"]];
    const { value } = await this.ask("google_request", { account: ownerOf(calendar), method: "GET", path: pathOf(calendar), query });
    return (value as { items: GoogleEvent[] }).items;
  }

  /** the titles Google has in a calendar, a title as many times as there are such events */
  async titles(calendar: string): Promise<string[]> {
    return (await this.events(calendar)).map((e) => e.summary ?? "");
  }

  /** an event made somewhere else, not in this app */
  async put(calendar: string, body: Json): Promise<void> {
    const { error } = await this.ask("google_request", { account: ownerOf(calendar), method: "POST", path: pathOf(calendar), body });
    expect(error).toBeUndefined();
  }

  /** a colleague, or the person on another device, changes an event: the app hears of it only by reading */
  async change(calendar: string, id: string, body: Json): Promise<void> {
    const { error } = await this.ask("google_request", { account: ownerOf(calendar), method: "PATCH", path: `${pathOf(calendar)}/${id}`, body });
    expect(error).toBeUndefined();
  }

  async signInExpires(): Promise<void> {
    await this.google.evaluate(() => localStorage.setItem("calm.mockExpired", "true"));
  }

  /** Nothing is on its way to Google and nothing new comes, held requests aside: what the app would send by itself has been sent */
  async quiet(): Promise<void> {
    for (let before = -1; before !== this.asked || this.onTheWay > 0; ) {
      before = this.asked;
      await new Promise((done) => setTimeout(done, 500));
    }
  }

  // --- what the windows ask for ---

  async answer(page: Page, command: string, args: Json): Promise<Answer> {
    if (command === "plugin:event|listen") {
      this.listeners.push({ page, event: String(args.event), handler: Number(args.handler) });
      return { value: args.handler };
    }
    if (command === "plugin:event|unlisten") {
      this.listeners = this.listeners.filter((l) => l.page !== page || l.handler !== args.eventId);
      return {};
    }
    if (command === "plugin:event|emit") return this.emit(String(args.event), args.payload);
    if (command === "ask_shown_windows") return this.tellShown();
    // show_main in src-tauri/src/desktop.rs
    if (command === "open_main") return args.date ? this.emit("open-date", { date: args.date }) : {};
    if (command === "quit_ready") {
      this.quitting?.waitsFor.delete(page);
      if (this.quitting?.waitsFor.size === 0) this.quitting.settled();
      return {};
    }
    if (command === "google_request") return this.request(args as unknown as Request);
    if (MOCKED.has(command)) return this.offline && NEEDS_NETWORK.has(command) ? { error: NO_NETWORK } : this.ask(command, args);
    if (command in RUST) return { value: RUST[command] };
    if (DONE_BY_RUST.has(command)) return { value: null };
    this.problems.push(`no answer for the command ${command}`);
    return { error: `test: no answer for the command ${command}` };
  }

  /** the main window reads events for the widget only while it is on screen (tell_shown in src-tauri/src/desktop.rs) */
  private tellShown(): Promise<Answer> {
    const widget = this.windows.some((page) => page.url().includes("window=widget"));
    return this.emit("windows-shown", { widget, agenda: false, number: ++this.shownTold });
  }

  private async emit(event: string, payload?: unknown): Promise<Answer> {
    // told in order; one that takes its time does not hold back the others
    await Promise.all(this.listeners.filter((l) => l.event === event).map(({ page, handler }) =>
      page
        .evaluate(([id, data]) => {
          const { runCallback } = (window as unknown as { __TAURI_INTERNALS__: { runCallback: (id: number, data: unknown) => unknown } }).__TAURI_INTERNALS__;
          return runCallback(id, data);
        }, [handler, { event, id: handler, payload }] as const)
        .catch((e: unknown) => {
          if (!page.isClosed() && !String(e).includes(RELOADED)) this.problems.push(`a window failed on ${event}: ${String(e)}`);
        })));
    return {};
  }

  private asked = 0;
  private onTheWay = 0;

  private async request(r: Request): Promise<Answer> {
    this.asked += 1;
    if (this.offline) return { error: NO_NETWORK };
    const holds = this.held.filter((h) => h.fits(r)).map((h) => h.until);
    if (holds.length) {
      this.waiting += 1;
      await Promise.all(holds);
      this.waiting -= 1;
    }
    this.onTheWay += 1;
    try {
      return await this.askGoogle(r);
    } finally {
      this.onTheWay -= 1;
    }
  }

  private async askGoogle(r: Request): Promise<Answer> {
    const limited = this.limited.has(r.account) && r.path.startsWith("/calendar/v3/");
    // a read of one event is asked for all the same
    if (limited && !isWrite(r) && !eventIdOf(r)) return { error: PAUSED };
    this.taken.push(r);
    const refusal = (limited && (isWrite(r) ? TOO_MANY : PAUSED)) || (this.silent.has(r.account) && BUSY);
    const answer = refusal ? { error: refusal } : await this.ask("google_request", r);
    if (answer.error) r.refused = true;
    // with an expired sign-in Rust has no token to go to Google with
    if ((answer.error as { kind?: string } | undefined)?.kind === "not_signed_in") this.taken.splice(this.taken.indexOf(r), 1);
    if (answer.error) return answer;
    if (isWrite(r)) await this.tellGuests(r, answer.value as GoogleEvent | null);
    return this.answerLost(r) ? { error: NO_NETWORK } : answer;
  }

  private meetings = new Map<string, string[]>();

  /** One meeting of both accounts: the work one organizes it, the personal one, the first in the list, is invited */
  async putSharedMeeting(id: string, summary: string, start: string, end: string): Promise<void> {
    const attendees = (self: string) => [
      { email: WORK, organizer: true, responseStatus: "accepted", ...(self === WORK ? { self: true } : {}) },
      { email: ME, responseStatus: "accepted", ...(self === ME ? { self: true } : {}) },
    ];
    const meeting = { id, iCalUID: `${id}@google.com`, summary, start: { dateTime: start }, end: { dateTime: end } };
    await this.put("work", { ...meeting, organizer: { email: WORK, self: true }, attendees: attendees(WORK) });
    await this.put(ME, { ...meeting, organizer: { email: WORK }, attendees: attendees(ME) });
    this.meetings.set(id, [ME]);
  }

  /** What the organizer changes is changed for the guests, never the other way round
   *  https://developers.google.com/workspace/calendar/api/concepts/sharing#shared_events */
  private async tellGuests(r: Request, now: GoogleEvent | null): Promise<void> {
    if (r.account !== WORK) return;
    for (const calendar of this.meetings.get(eventIdOf(r)) ?? []) {
      const body = now ? { summary: now.summary, start: now.start, end: now.end } : undefined;
      await this.ask("google_request", { account: calendar, method: r.method, path: `${pathOf(calendar)}/${eventIdOf(r)}`, body });
    }
  }

  private ask(command: string, args: Json): Promise<Answer> {
    return this.google.evaluate(async ([command, args]) => {
      const path = "/src/shared/api/mock.ts";
      const { mockInvoke } = await import(/* @vite-ignore */ path);
      try {
        return { value: (await mockInvoke(command, args)) as unknown };
      } catch (error) {
        // an error of the mock itself is no answer of Google
        if (error instanceof Error) throw error;
        return { error };
      }
    }, [command, args] as const);
  }
}

const ownerOf = (calendar: string): string => (calendar === "work" ? WORK : ME);
const pathOf = (calendar: string): string => `/calendar/v3/calendars/${encodeURIComponent(calendar)}/events`;
/** the event a request is about; empty for a new one */
export const eventIdOf = (r: Request): string => decodeURIComponent(/\/events\/([^/]+)/.exec(r.path)?.[1] ?? "");
export const calendarOf = (r: Request): string => decodeURIComponent(/\/calendars\/([^/]+)/.exec(r.path)?.[1] ?? "");
export const isWrite = (r: Request): boolean => r.method !== "GET";

export const test = base.extend<{ desktop: Desktop }>({
  desktop: async ({ context, lang, now, storage }, use) => {
    const windows = { desktop: undefined as Desktop | undefined };
    await context.exposeBinding("calmDesktop", ({ page }, command: string, args: Json) => windows.desktop?.answer(page, command, args));
    // the clock goes on through a restart
    await context.addInitScript(setup, { now, storage: {}, startedAt: Date.now() });
    // Google is asked from a page of the same address, with none of the app in it
    await context.route("**/google-of-the-test", (route) => route.fulfill({ contentType: "text/html", body: "<title>Google</title>" }));
    const google = await context.newPage();
    await google.goto("/google-of-the-test");
    await google.evaluate((saved) => {
      for (const [key, value] of Object.entries(saved)) localStorage.setItem(`calm.${key}`, JSON.stringify(value));
    }, { lang, view: "week", welcome: true, ...storage });
    windows.desktop = new Desktop(google, async () => {
      const page = await context.newPage();
      await page.addInitScript(asTauri);
      return page;
    });
    await use(windows.desktop);
    expect(windows.desktop.problems).toEqual([]);
  },
});

export { expect };
