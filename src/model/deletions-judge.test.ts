// The judge judged: it finds the three ways the list of decisions (stopped on 2026-12-29) deleted a meeting the person had
// kept, and has nothing to say against the four lines of the new rule.
import { allSettled, type EventCallable, fork, scopeBind, type Unit } from "effector";
import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { type RawEvent, toCalendarEvent } from "@/shared/api/google-events";
import { afterEarlierWrites } from "@/shared/api/write-queue";
import type { AppError, Calendar, CalendarEvent } from "@/shared/api/types";
import { fetchStatusFx, signOutClicked, signOutFx } from "./auth";
import { calendarsRequested, fetchCalendarsFx } from "./calendars";
import { $deletions, $waiting, deletionTakenBack, readMineFx, withoutDeleted } from "./deletions";
import { $signOutQuestion, signOutCancelled, signOutConfirmed } from "./deletions-send";
import { deleteRequested } from "./editor";
import { copiesLagFx, fetchEventsFx } from "./events";
import { $undo, undoClicked, undoDismissed, undoTimerFx } from "./undo-bar";
import { $unsentList } from "./unsent";
import { A, anyChain, judged, settle, type Step, type Subject, type There, type World } from "./deletions-judge.test-utils";

const google = await vi.hoisted(async () => {
  type Pages = { run: <T>(page: number, work: () => T) => T; getStore: () => number | undefined };
  const { AsyncLocalStorage } = await vi.importActual<{ AsyncLocalStorage: new () => Pages }>("node:async_hooks");
  return { world: undefined as World | undefined, disk: new Map<string, string>(), page: 0, pages: new AsyncLocalStorage() };
});
/** what a page that is gone has asked reaches Google, but no answer reaches the page, and it asks and writes nothing more */
const alive = async <T,>(work: () => T): Promise<T> => {
  const isGone = () => google.pages.getStore() !== google.page;
  const gone = { kind: "network", message: "the page is gone" } satisfies AppError;
  if (isGone()) throw gone;
  try {
    return await work();
  } finally {
    if (isGone()) throw gone;
  }
};
vi.mock("@/shared/api/bridge", async (original) => ({
  ...(await original<typeof import("@/shared/api/bridge")>()),
  googleRequest: (...asked: [string, string, string]) => alive(() => google.world?.request("deletion", ...asked)),
  mineRead: async () => [...google.disk],
  mineWrite: (put: [string, string][], remove: string[]) => alive(() => {
    if (google.world?.isDiskFull) throw { kind: "other", message: "13" } satisfies AppError;
    for (const id of remove) google.disk.delete(id);
    for (const [id, body] of put) google.disk.set(id, body);
  }),
}));
vi.mock("@/shared/lib/log", async (original) => ({ ...(await original<typeof import("@/shared/lib/log")>()), logError: vi.fn() }));

type Raw = Record<string, unknown> & { recurrence?: string[] };
type Address = { calendar: string; account: string; id: string; day?: { series: string; at: number }; organizes: boolean; done?: true };
type Waiting = { from: boolean; addresses: Address[]; failed?: true };
/** what the old rule did wrong: a deletion that had left the list went all the same, out of the queue or started a second
 *  time for a save; and it went after the event into another calendar */
type Old = "queued" | "follows" | "again";

const planned = ({ raw }: There) => Date.parse(String((raw.originalStartTime as { dateTime?: string } | undefined)?.dateTime));
const isTakenBy = ({ from, addresses }: Waiting, e: There) =>
  addresses.some((a) => a.calendar === e.calendar && (a.day
    ? e.raw.recurringEventId === a.day.series && (from ? planned(e) >= a.day.at : planned(e) === a.day.at)
    : e.raw.id === a.id));

type Press = (e: There, body: object, takesBack?: true) => boolean;
/** what is the same by the old rule and by the new one: the screen, and the changes that go to Google in their turn */
const pressesOn = (world: World, isTaken: (e: There) => boolean, takeBack: (e: There) => void) => {
  let screen: There[] = [];
  const moving: unknown[] = [];
  const inTurn = (id: unknown, method: string, e: There, path: string, query: Record<string, string>, body?: object) =>
    afterEarlierWrites(String(id), () => world.request("change", e.account, method, `/calendar/v3/calendars/${encodeURIComponent(e.calendar)}/events/${path}`, query, body as never)).catch(() => {});
  const change: Press = (e, body, takesBack) => {
    if (isTaken(e)) return false;
    if (takesBack) takeBack(e);
    void inTurn(e.raw.recurringEventId ?? e.raw.id, "PATCH", e, String(e.raw.id), {}, body);
    return true;
  };
  return {
    seen: () => screen.filter((e) => !isTaken(e)),
    isMoving: (e: There) => moving.includes(e.raw.id),
    read: () => {
      if (world.network) screen = [...screen.filter((e) => !world.shows(e) && world.signedIn.length < 2), ...world.present().filter(world.shows)];
    },
    recolor: (e: There) => change(e, { colorId: "2" }, true),
    rename: (e: There) => change(e, { description: "renamed" }),
    move: (e: There) => {
      moving.push(e.raw.id);
      takeBack(e);
      void inTurn(e.raw.id, "POST", e, `${String(e.raw.id)}/move`, { destination: e.calendar === A ? "sport" : A }).finally(() => moving.splice(moving.indexOf(e.raw.id), 1));
      return true;
    },
  };
};

const account = (email: string, signedIn: boolean) => ({ email, signedIn, features: [] });
/** The new rule in the app itself, but for its screen: the bar with "Undo", the list, the disk and the sending */
const theApp = (world: World): Subject => {
  google.world = world;
  google.disk = new Map();
  google.page++;
  let signedOut: string[] = [];
  const accounts = () => ["a@x", "b@x"].filter((email) => !signedOut.includes(email)).map((email) => account(email, world.signedIn.some((active) => active === email)));
  const listed = Object.entries({ "a@x": ["a@x", "sport"], "b@x": ["b@x"] }).flatMap(([email, ids]) =>
    ids.map((googleId) => ({ id: `${email}\u0000${googleId}`, googleId, account: email, name: googleId, selected: true, accessRole: "owner" }) as Calendar));
  const started = () => fork({
    handlers: [
      [undoTimerFx, () => -1],
      [copiesLagFx, () => undefined],
      [signOutFx, async (email: string) => void signedOut.push(email)],
      [fetchStatusFx, async () => ({ clientSource: "file" as const, accounts: accounts() })],
      [fetchEventsFx, async ({ id }: { id: number }) => ({ events: [], failed: [], lost: false, id })],
      [fetchCalendarsFx, async ({ accounts: asked }: { accounts: string[] }) => {
        if (!world.network) throw { kind: "network", message: "offline" } satisfies AppError;
        return { calendars: listed.filter((c) => asked.includes(c.account)), failed: [], lost: [] };
      }],
    ],
  });
  let scope = started();
  const press = <T,>(event: Unit<T>) => (value?: T) => google.pages.run(google.page, () => (scopeBind(event as EventCallable<T>, { scope }) as (value?: T) => void)(value));
  const eventOf = ({ account: email, calendar, raw }: There) => toCalendarEvent(`${email}\u0000${calendar}`, raw as RawEvent) as CalendarEvent;
  const presses = pressesOn(world, (e) => withoutDeleted([eventOf(e)], scope.getState($deletions)).length === 0, () => {});
  return {
    ...presses,
    sees: presses.seen,
    delete: (e, days) => {
      if (presses.isMoving(e)) return false;
      const alsoIn = presses.seen().filter((c) => c.meeting === e.meeting && c.day === e.day && c.calendar !== e.calendar).map((c) => {
        const { id, calendarId, recurringEventId, organizerSelf } = eventOf(c);
        return { id, calendarId, recurringEventId, own: true as const, notifiesGuests: organizerSelf !== false };
      });
      const event = eventOf(e);
      press(deleteRequested)({ scope: days, event: { ...event, alsoIn } });
      return true;
    },
    undo: async () => {
      const isShown = scope.getState($undo) !== null;
      press(undoClicked)();
      await settle();
      return isShown;
    },
    restore: async (which) => {
      const { unsent } = scope.getState($unsentList);
      const row = unsent.filter(({ canReturn, isSending }) => canReturn && !isSending)[which];
      if (row) press(deletionTakenBack)(row.id);
      await settle();
      return row !== undefined;
    },
    signOut: async (email, confirms) => {
      press(signOutClicked)(email);
      for (let i = 0; i < 12; i++) await settle();
      if (scope.getState($signOutQuestion)) press(confirms ? signOutConfirmed : signOutCancelled)();
      await settle();
      const isOut = signedOut.includes(email);
      signedOut = [];
      press(fetchStatusFx)();
      await settle();
      return isOut;
    },
    restart: async () => {
      // the design names it as a loss: taken back or over, and the full disk has not taken it
      if (scope.getState($waiting).some(({ leaves, isKept, isBehind }) => leaves || isBehind || !isKept)) return;
      google.page++;
      scope = started();
      await google.pages.run(google.page, () => allSettled(readMineFx, { scope }));
    },
    refresh: async () => {
      presses.read();
      press(undoDismissed)();
      press(fetchStatusFx)();
      await settle();
      press(calendarsRequested)();
      await settle();
    },
    waits: () => scope.getState($waiting).filter(({ deletion, leaves }) => leaves ?? (!deletion.over && deletion.copies.some(({ state }) => state === "waiting"))).length,
  };
};

/** The old rules: what is deleted is seen again once its request has failed, and a change of it takes the deletion back */
const sketch = (old: Old) => (world: World): Subject => {
  let list: Waiting[] = [];
  const busy = new Set<Waiting>();
  const ask = (by: string, { account, calendar }: Pick<Address, "account" | "calendar">, method: string, id: string, body?: object) =>
    world.request(by, account, method, `/calendar/v3/calendars/${encodeURIComponent(calendar)}/events/${id}`, {}, body as never) as Promise<Raw>;
  const isHidden = (e: There) => list.some((w) => !w.failed && isTakenBy(w, e));
  const takeBack = (e: There) => (list = list.filter((w) => !isTakenBy(w, e)));
  const presses = pressesOn(world, isHidden, takeBack);

  const unlessGone = (e: unknown): "empty" => {
    if ([404, 410].includes((e as AppError).status ?? 0)) return "empty";
    throw e;
  };
  const read = async (a: Address, id: string): Promise<Raw | "empty"> => {
    try {
      const found = await ask("read", a, "GET", id);
      return found.status === "cancelled" ? "empty" : found;
    } catch (e) {
      return unlessGone(e);
    }
  };
  /** the request that deletes it, or why there is none */
  const at = async (a: Address, from: boolean): Promise<"empty" | "other" | (() => Promise<unknown>)> => {
    const found = await read(a, a.day?.series ?? a.id);
    const moved = old === "follows" && !a.day && found === "empty" ? world.present().find((e) => e.raw.id === a.id && e.account === a.account) : undefined;
    if (moved) return () => ask("deletion", moved, "DELETE", a.id);
    if (found === "empty") return "empty";
    if (Boolean(found.recurrence) !== Boolean(a.day)) return "other";
    if (!a.day) return () => ask("deletion", a, "DELETE", a.id);
    const day = await read(a, a.id);
    const start = Date.parse(String((found.start as { dateTime?: string }).dateTime));
    if (Number.isNaN(start) || new Date(start).getUTCHours() !== new Date(a.day.at).getUTCHours()) return "other";
    if (!from) return day === "empty" ? "empty" : () => ask("deletion", a, "DELETE", a.id);
    if (a.day.at <= start) return () => ask("deletion", a, "DELETE", a.day?.series as string);
    const until = new Date(a.day.at - 1000).toISOString().replace(/[-:]|\.\d+/g, "");
    return () => ask("deletion", a, "PATCH", a.day?.series as string, { recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${until}`] });
  };
  const through = async (w: Waiting, isStopped: () => boolean): Promise<void> => {
    const left = w.addresses.filter((a) => !a.done).sort((a, b) => Number(b.organizes) - Number(a.organizes));
    const found = new Map<Address, Awaited<ReturnType<typeof at>>>();
    for (const a of left) {
      try {
        found.set(a, await at(a, w.from));
      } catch {
        if (a.organizes) throw OFF;
      }
    }
    const ends = [...found].some(([a, what]) => what === "other" || (what === "empty" && a.organizes));
    if (ends) return void (list = list.filter((other) => other !== w));
    for (const [a, what] of found) {
      if (isStopped()) return;
      if (typeof what === "function" && (await what().catch(unlessGone)) === "empty" && a.organizes) return void (list = list.filter((other) => other !== w));
      a.done = true;
    }
    if (left.some((a) => !a.done)) throw OFF;
    list = list.filter((other) => other !== w);
  };
  const OFF = new Error("waits");
  const send = async (w: Waiting, started: "alone" | "for a save" = "alone"): Promise<void> => {
    if (busy.has(w) && started === "alone") return;
    busy.add(w);
    const goesAnyway = old === "queued" || (old === "again" && started === "for a save");
    const [first] = w.addresses;
    try {
      // the copies of a meeting have one id: the queue is entered once
      await afterEarlierWrites(first.day?.series ?? first.id, () => through(w, () => !goesAnyway && !list.includes(w)));
    } catch {
      w.failed = true;
    } finally {
      busy.delete(w);
    }
  };
  return {
    ...presses,
    sees: presses.seen,
    rename: (e) => {
      if (old === "again") for (const w of list) if (w.addresses[0].day?.series === e.raw.recurringEventId) void send(w, "for a save");
      return presses.rename(e);
    },
    delete: (e, scope) => {
      if (presses.isMoving(e)) return false;
      const copies = presses.seen().filter((c) => c.meeting === e.meeting && c.day === e.day);
      list.push({
        from: scope === "following",
        addresses: copies.map((c) => ({
          calendar: c.calendar, account: c.account, id: String(c.raw.id), organizes: Boolean((c.raw.organizer as { self?: true }).self),
          ...(c.day ? { day: { series: String(c.raw.recurringEventId), at: planned(c) } } : {}),
        })),
      });
      return true;
    },
    undo: () => {
      const last = list.filter((w) => !w.failed).at(-1);
      list = list.filter((w) => w !== last);
      return last !== undefined;
    },
    refresh: async () => {
      presses.read();
      for (const w of list) void send(w);
      await settle();
    },
    waits: () => list.length,
  };
};

const solo = { meeting: "Solo", day: 11, of: A } as const;
const monday = (day: 11 | 18) => ({ meeting: "Standup", day, of: A }) as const;
const [refresh, ok, busy]: Step[] = [{ does: "refresh" }, { does: "answer", which: 0, how: "ok" }, { does: "answer", which: 0, how: "busy" }];
const recolor = (what: typeof solo | ReturnType<typeof monday>): Step => ({ does: "recolor", ...what, stale: false });
const remove = (what: typeof solo | ReturnType<typeof monday>): Step => ({ does: "delete", ...what, following: false });

/** The seed and the chain of a run that failed outlive its output: a failure nobody can repeat is a real bug until shown
 *  otherwise. In .gitignore */
const FAILURES = "judge-failures.log";
/** ms. A run out of time tells so with its seed; the limit of the test itself would only cut it off */
const LIMIT = 100_000;
const LOSSES: [Old, string, Step[]][] = [
  ["queued", "Solo in a@x", [recolor(solo), remove(solo), refresh, { does: "undo" }, ok, ok]],
  ["follows", "Solo in sport", [remove(solo), refresh, busy, { does: "phone", meeting: "Solo", change: "to Sport" }, { does: "network", is: false }, refresh, { does: "network", is: true }, refresh, recolor(solo), ok, ok]],
  ["again", "Standup 11 in a@x", [remove(monday(11)), refresh, { does: "rename", ...monday(18) }, busy, recolor(monday(11)), ok, ok]],
];

describe("the judge of deletions", () => {
  it.each(LOSSES)("finds what was lost by the old rule: a deletion that is %s", async (old, lost, steps) => {
    expect(await judged(steps, sketch(old))).toContain(`kept, yet deleted: ${lost}`);
    expect(await judged(steps, theApp)).toEqual([]);
  });

  it("lets the loss the design names pass, by its name: moved away on the phone, seen there and moved back while the deletion waits", async () => {
    const dentist = { meeting: "Dentist", day: 11, of: A } as const;
    const steps: Step[] = [
      { does: "delete", ...dentist, following: false }, refresh, { does: "phone", meeting: "Dentist", change: "to Sport" }, refresh,
      { does: "move", ...dentist }, { does: "answer", which: 0, how: "offline" }, ok, refresh, ok,
    ];
    const passed = new Set<string>();
    expect(await judged(steps, theApp, passed)).toEqual([]);
    expect([...passed]).toEqual(["came back"]);
  });

  // the review found it on paper: the copy was deleted, as nothing stood at the organizer's address any more
  it("lets the copy of a meeting live that was moved to a calendar the app does not show", async () => {
    const dentist = { meeting: "Dentist", day: 11, of: A } as const;
    expect(await judged([{ does: "delete", ...dentist, following: false }, { does: "phone", meeting: "Dentist", change: "out of sight" }, refresh, ok, ok], theApp)).toEqual([]);
  });

  // one chain of some 16,000 had it: the organizer's day of 4 January was deleted before, so only the copy was chosen
  it("lets a copy go that was deleted by itself, with the later days of the organizer's on the screen", async () => {
    const steps: Step[] = [
      { does: "signedIn", accounts: ["b@x"] }, { does: "delete", meeting: "Standup", day: 4, of: A, following: false },
      { does: "phone", meeting: "Standup", change: "an hour later" }, refresh, { does: "delete", meeting: "Standup", day: 4, of: "b@x", following: true }, refresh,
    ];
    expect(await judged(steps, theApp)).toEqual([]);
  });

  // the rules of the switch had it on paper: tried again, the deletion went on without the organizer's address
  it("lets the copy of a meeting live whose organizer's calendar has refused the deletion", async () => {
    const dentist = { meeting: "Dentist", day: 11, of: A } as const;
    const steps: Step[] = [{ does: "delete", ...dentist, following: false }, { does: "forbidden", accounts: [A] }, refresh, ok, { does: "forbidden", accounts: [] }, refresh, ok, refresh, ok];
    expect(await judged(steps, theApp)).toEqual([]);
  });

  // the run before the release of 0.22.0 had it: the judge took the two for one, and called the second deletion wrong
  it("tells a guest's copy deleted by itself, after a sign-out and in, from the meeting: each is taken back alone", async () => {
    const dentist = (of: "a@x" | "b@x") => ({ does: "delete", meeting: "Dentist", day: 4, of, following: false }) as const;
    const twice: Step[] = [dentist("a@x"), { does: "signOut", of: "b@x", confirms: true }, dentist("b@x"), { does: "move", meeting: "Solo", day: 4, of: A }, busy];
    // the first in the list that Google is not being asked about
    const restore: Step = { does: "restore", which: 0 };
    const theMeeting = [...twice, restore];
    const theCopy = [...twice, refresh, busy, busy, restore];
    for (const steps of [theMeeting, theCopy, [...theCopy, busy, restore]]) expect(await judged(steps, theApp)).toEqual([]);
  });

  const inA: Step = { does: "delete", meeting: "Dentist", day: 4, of: A, following: false };
  const outOfB: Step = { does: "signOut", of: "b@x", confirms: true };
  it("knows a meeting parted from its copy as taken back, though a full disk has not taken that yet", async () => {
    expect(await judged([inA, outOfB, { does: "disk", isFull: true }, { does: "undo" }, refresh, ok, ok], theApp)).toEqual([]);
  });

  it("lets a copy go by its own deletion while the meeting, deleted anew by itself, still lives", async () => {
    const inB: Step = { does: "delete", meeting: "Dentist", day: 4, of: "b@x", following: false };
    expect(await judged([inA, outOfB, inB, busy, { does: "restore", which: 0 }, inA, ok, ok, refresh, ok, ok], theApp)).toEqual([]);
  });

  // one chain of some 90,000 had it
  it("forgets that the meeting was deleted with its copy once that is taken back: the copy's own deletion goes on", async () => {
    const standup = (day: 4 | 18, of: "a@x" | "b@x", following: boolean): Step => ({ does: "delete", meeting: "Standup", day, of, following });
    const steps = [standup(18, A, false), outOfB, standup(18, "b@x", true), standup(4, A, true)];
    expect(await judged([...steps, { does: "undo" }], theApp)).toEqual([]);
    expect(await judged([...steps, { does: "disk", isFull: true }, { does: "undo" }], theApp)).toEqual([]);
  });

  // the known loss #578, met by CI on 2027-01-02: once it is fixed, nothing is wrong here, and the random chains may play it
  const day4: Step = { does: "delete", meeting: "Standup", day: 4, of: A, following: false };
  it.each<[string, Step[], string]>([
    ["deleted again", [ok], "the meeting lives, its copy deleted: Standup 4 in b@x"],
    ["deleted again and taken back", [{ does: "undo" }], "kept, yet deleted: Standup 4 in b@x"],
  ])("finds the copy of a day that came back still deleted by the first deletion: %s", async (_, end, loss) => {
    const steps: Step[] = [day4, refresh, ok, { does: "phone", meeting: "Standup", change: "made a series" }, busy, day4, ...end];
    expect(await judged(steps, theApp)).toEqual([loss]);
  });

  it.each<[string, Step[]]>([
    ["the guest's account, and the organizer's meeting still goes", [inA, outOfB, refresh, ok, ok]],
    ["the guest's account, and the meeting deleted anew and taken back stays", [inA, outOfB, { does: "undo" }, inA, { does: "undo" }, refresh, ok, ok]],
    ["the organizer's account, and nothing more goes", [{ does: "network", is: false }, inA, { does: "signOut", of: A, confirms: true }, { does: "network", is: true }, refresh, ok, ok]],
  ])("is content with a sign-out while a meeting of both accounts waits to be deleted: %s", async (_, steps) => {
    expect(await judged(steps, theApp)).toEqual([]);
  });

  const holds = (old: Old | undefined, numRuns: number, seed?: number, said = "") =>
    fc.assert(fc.property(anyChain, async (steps) => {
      const wrong = await judged(steps, old ? sketch(old) : theApp, undefined, true);
      if (wrong.some((what) => what.includes(said))) throw new Error(wrong.join("; "));
    }), { numRuns, seed, plugins: [fc.interruptAfterTimeLimit(LIMIT, { failOnInterrupt: true })] });

  it.each(LOSSES)("finds something wrong by itself: %s", async (old) => {
    await expect(holds(old, 3000, 1, "kept, yet deleted")).rejects.toMatchObject({ cause: { message: expect.stringContaining("kept, yet deleted") as string } });
  });

  it("has nothing against the new rule and the code that sends by it", () =>
    holds(undefined, 1000).catch(async (e: unknown) => {
      const { appendFileSync } = await vi.importActual<{ appendFileSync: (file: string, text: string) => void }>("node:fs");
      appendFileSync(FAILURES, `${new Date().toISOString()} ${String(e)}\n\n`);
      throw e;
    }), LIMIT + 10_000);
});
