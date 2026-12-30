// The rule of deletions with the real Google behind the app's own list, bar and sending: each check looks at what Google
// holds before and after. The network, the disk and the sign-out are of the check alone (bridge.ts).
// Two test accounts at once need the build with their sign-ins: account D with C as its guest, as their calendars are not shared.
import { allSettled, createWatch, fork } from "effector";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, Scope } from "@/shared/api/types";
import { computer, hasAllAccounts, scope as fence } from "./bridge";
import { createEvent, createSeries, holidayCalendar, instances, moveEvent, patchEvent, patchSeries, secondAccount, stands, testCalendars, titled, type Calendars } from "./kit";

let own: Calendars;
beforeAll(async () => {
  own = await testCalendars();
});
beforeEach(() => {
  Object.assign(computer, { accounts: [fence.account], isOnline: true, zone: undefined, mayWrite: [], stopped: [] });
  computer.disk.clear();
});
/** nothing the app sent was unexpected, and nothing expected is missing */
afterEach(() => expect({ stopped: computer.stopped, notSent: computer.mayWrite }).toEqual({ stopped: [], notSent: [] }));
/** the only changes the app may make at Google in this check; without a word it may make none */
const expects = (...writes: string[]) => void (computer.mayWrite = writes);

/** a day of its own for each check, far from what earlier runs left on the screen: a Monday to a Friday in 2027 */
let checks = 0;
const FIRST = Date.UTC(2027, 1, 1);
const runDay = Math.floor(Date.now() / 60_000) % 40;
const nextWeek = (): string => new Date(FIRST + (runDay + checks++) * 7 * 86_400_000).toISOString().slice(0, 10);
const plus = (day: string, days: number): string => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);

/** the main window at its start, on the week of the day */
const start = async (day: string) => {
  localStorage.clear();
  vi.resetModules();
  const [auth, events, editor, bar, deletions, sending, unsent, view, changes] = await Promise.all([
    import("@/model/auth"), import("@/model/events"), import("@/model/editor"), import("@/model/undo-bar"), import("@/model/deletions"),
    import("@/model/deletions-send"), import("@/model/unsent"), import("@/model/view"), import("@/shared/api/changes"),
  ]);
  const scope = fork({ handlers: [[bar.undoTimerFx, () => -1], [events.copiesLagFx, () => undefined]] });
  createWatch({ unit: events.eventsChanged, scope, fn: () => {} });
  changes.onEventsChanged((change) => void allSettled(events.eventsChanged, { scope, params: change }));
  await allSettled(deletions.readDeletionsFx, { scope });
  await allSettled(view.dateSelected, { scope, params: new Date(`${day}T12:00:00`) });
  await allSettled(auth.fetchStatusFx, { scope });
  const shown = () => scope.getState(events.$events);
  return {
    refresh: () => allSettled(events.refreshRequested, { scope }),
    find: (id: string, account = fence.account): CalendarEvent => {
      const event = shown().find((e) => e.id === id && e.account.toLowerCase() === account);
      if (!event) throw new Error(`the app does not show ${id}`);
      return event;
    },
    isShown: (id: string) => shown().some((e) => e.id === id),
    /** as the person does it: the card, Delete, and the bar with Undo is over */
    remove: async (event: CalendarEvent, days: Scope = "this") => {
      await allSettled(editor.eventOpened, { scope, params: event });
      await allSettled(editor.deleteClicked, { scope });
      if (event.recurring) await allSettled(editor.scopeChosen, { scope, params: days });
      await allSettled(bar.undoDismissed, { scope });
    },
    restore: (id: string) => allSettled(deletions.deletionTakenBack, { scope, params: id }),
    rows: () => scope.getState(unsent.$unsentList),
    ended: () => scope.getState(deletions.$ended).map(({ over }) => over.why),
    signOut: () => allSettled(auth.signOutClicked, { scope, params: fence.account }),
    question: () => scope.getState(sending.$signOutQuestion),
    confirm: () => allSettled(sending.signOutConfirmed, { scope }),
  };
};
type App = Awaited<ReturnType<typeof start>>;

const note = (what: string, state: unknown) => console.log(`${expect.getState().currentTestName?.split(" > ").at(-1)} | ${what}: ${JSON.stringify(state)}`);
/** what Google holds by these names */
const seen = async (when: string, asked: Record<string, () => Promise<unknown>>): Promise<Record<string, unknown>> => {
  const state = Object.fromEntries(await Promise.all(Object.entries(asked).map(async ([name, ask]) => [name, await ask()] as const)));
  note(when, state);
  return state;
};
const offline = async (work: () => Promise<unknown>) => {
  computer.isOnline = false;
  try {
    await work();
  } finally {
    computer.isOnline = true;
  }
};
/** deleted without a network, then something changes at Google, then the network is back */
const deletedOffline = async (app: App, event: CalendarEvent, meanwhile: () => Promise<unknown>, days: Scope = "this") => {
  await offline(() => app.remove(event, days));
  expect(app.isShown(event.id)).toBe(false);
  expect(app.rows().unsent).toHaveLength(1);
  await meanwhile();
  await app.refresh();
};
const weekly = (day: string, title: string, count = 4) =>
  createSeries(own.primary, { start: `${day}T09:00`, recurrence: [`RRULE:FREQ=WEEKLY;COUNT=${count}`], title: titled(title) });

describe("a deletion at once, against real Google", () => {
  it("a single event goes, and the one beside it stays", async () => {
    const day = nextWeek();
    const [gone, stays] = [await createEvent(own.primary, day, 9, titled("deletion: a single event")), await createEvent(own.primary, day, 11, titled("deletion: the event beside it stays"))];
    const both = { gone: () => stands(own.primary, gone.id), stays: () => stands(own.primary, stays.id) };
    const before = await seen("before", both);
    const app = await start(day);
    expects(`DELETE ${own.primary} ${gone.id}`);
    await app.remove(app.find(gone.id));
    expect(await seen("after", both)).toEqual({ ...before, gone: "cancelled" });
    expect([app.isShown(gone.id), app.isShown(stays.id), app.rows().unsent, computer.disk.size]).toEqual([false, true, [], 0]);
  });

  it.each<[string, number, Scope, number[]]>([
    ["one day of a series", 1, "this", [0, 2, 3]],
    ["a day with the following ones", 2, "following", [0, 1]],
    ["a whole series, from its first day", 0, "following", []],
  ])("%s: only that goes", async (what, from, days, left) => {
    const day = nextWeek();
    const [series, other] = [await weekly(day, `deletion: ${what}`), await weekly(day, "deletion: the series beside it stays")];
    const daysOf = (s: typeof series) => async () => (await instances(s)).map((e) => String(e.originalStartTime?.dateTime ?? e.start?.dateTime).slice(0, 10)).sort();
    const master = () => stands(own.primary, series.id);
    const before = await seen("before", { days: daysOf(series), other: daysOf(other), master });
    const planned = before.days as string[];
    const app = await start(plus(day, from * 7));
    const isWhole = left.length === 0;
    const chosen = (await instances(series))[from].id;
    expects(days === "this" ? `DELETE ${own.primary} ${chosen}` : `${isWhole ? "DELETE" : "PATCH"} ${own.primary} ${series.id}`);
    await app.remove(app.find(chosen), days);
    const after = await seen("after", { ...(isWhole ? {} : { days: daysOf(series) }), other: daysOf(other), master });
    expect(after).toMatchObject({ other: before.other, ...(isWhole ? { master: "cancelled" } : { days: left.map((i) => planned[i]) }) });
    expect([app.rows().unsent, computer.disk.size]).toEqual([[], 0]);
  });
});

type Changed = [string, "single" | "moved", Scope];
describe("deleted without a network and changed in Google meanwhile, against real Google", () => {
  it("a single event moved to another hour goes, and the person is told where it was", async () => {
    const day = nextWeek();
    const event = await createEvent(own.primary, day, 9, titled("deletion offline: moved to another hour"));
    const held = { event: () => stands(own.primary, event.id) };
    await seen("before", held);
    const app = await start(day);
    await deletedOffline(app, app.find(event.id), async () => {
      const at = (hour: number) => ({ dateTime: `${day}T${hour}:00:00`, timeZone: "America/New_York" });
      await patchEvent(own.primary, event.id, { start: at(14), end: at(15) });
      await seen("moved", held);
      expects(`DELETE ${own.primary} ${event.id}`);
    });
    expect([await seen("after", held), app.ended()]).toEqual([{ event: "cancelled" }, ["rescheduled"]]);
  });

  it("a single event made a series stays, with the reason", async () => {
    const day = nextWeek();
    const event = await createEvent(own.primary, day, 9, titled("deletion offline: made a series"));
    const held = { event: () => stands(own.primary, event.id), first: () => stands(own.primary, `${event.id}_${day.replaceAll("-", "")}T${new Date(event.start?.dateTime ?? "").toISOString().slice(11, 19).replaceAll(":", "")}Z`) };
    await seen("before", { event: held.event });
    const app = await start(day);
    let changed: unknown;
    await deletedOffline(app, app.find(event.id), async () => {
      await patchEvent(own.primary, event.id, { recurrence: ["RRULE:FREQ=WEEKLY;COUNT=3"] });
      changed = await seen("made a series", held);
    });
    expect([await seen("after", held), app.ended(), app.rows().unsent]).toEqual([changed, ["series"], []]);
    expect(changed).toMatchObject({ event: expect.stringMatching(/^confirmed .* series$/), first: expect.stringMatching(/^confirmed/) });
  });

  it.each<Changed>([["made a single event", "single", "this"], ["moved to another hour", "moved", "this"], ["moved to another hour, with the following days", "moved", "following"]])("a day of a series %s stays, with the reason", async (what, why, days) => {
    const day = nextWeek();
    const series = await weekly(day, `deletion offline: a series ${what}`);
    const held = { series: () => stands(own.primary, series.id), days: async () => (await instances(series)).filter((e) => e.status !== "cancelled").length };
    await seen("before", { series: held.series, days: held.days });
    const second = (await instances(series))[1].id;
    const app = await start(plus(day, 7));
    let changed: unknown;
    await deletedOffline(app, app.find(second), async () => {
      const at = (hour: number) => ({ dateTime: `${day}T${hour}:00:00`, timeZone: "America/New_York" });
      await patchSeries(series, why === "single" ? { recurrence: [] } : { start: at(13), end: at(14) });
      changed = await seen("changed", why === "single" ? { series: held.series } : held);
    }, days);
    expect(await seen("after", why === "single" ? { series: held.series } : held)).toEqual(changed);
    expect([app.ended(), app.rows().unsent]).toEqual([[why], []]);
  });

  it.each([["as the calendar gives it", undefined], ["by the clock of New York", "America/New_York"], ["by the clock of Tokyo", "Asia/Tokyo"]])("moved to another calendar it stays there, with the reason: %s", async (_, zone) => {
    const day = nextWeek();
    const event = await createEvent(own.primary, day, 9, titled("deletion offline: moved to another calendar"));
    const held = { before: () => stands(own.primary, event.id), team: () => stands(own.team, event.id) };
    const before = await seen("before", held);
    const app = await start(day);
    await deletedOffline(app, app.find(event.id), async () => {
      await moveEvent(own.primary, event.id, own.team);
      await seen("moved", held);
      computer.zone = zone;
    });
    computer.zone = undefined;
    expect(app.ended()).toEqual(["calendar"]);
    expect(await seen("after", held)).toEqual({ before: "cancelled", team: before.before });
  });
});

describe("taken back or refused, against real Google", () => {
  it("Restore before the network is back: nothing goes", async () => {
    const day = nextWeek();
    const event = await createEvent(own.primary, day, 9, titled("deletion offline: restored"));
    const held = { event: () => stands(own.primary, event.id) };
    const before = await seen("before", held);
    const app = await start(day);
    await offline(async () => {
      await app.remove(app.find(event.id));
      await app.restore(app.rows().unsent[0].id);
    });
    expect(app.isShown(event.id)).toBe(true);
    await app.refresh();
    await (await start(day)).refresh();
    expect([await seen("after", held), computer.disk.size]).toEqual([before, 0]);
  });

  it("a sign-out that loses the deletion: nothing goes, after a new sign-in either", async () => {
    const day = nextWeek();
    const event = await createEvent(own.primary, day, 9, titled("deletion offline: signed out"));
    const held = { event: () => stands(own.primary, event.id) };
    const before = await seen("before", held);
    const app = await start(day);
    await offline(async () => {
      await app.remove(app.find(event.id));
      await app.signOut();
      expect(app.question()?.titles).toHaveLength(1);
      await app.confirm();
    });
    expect([computer.accounts, computer.disk.size]).toEqual([[], 0]);
    computer.accounts = [fence.account];
    const again = await start(day);
    await again.refresh();
    expect([await seen("after", held), again.isShown(event.id)]).toEqual([before, true]);
  });

  it("what the account may not delete is refused, hidden with its row, and seen again after Restore", async () => {
    const holidays = await holidayCalendar();
    const day = "2027-05-03";
    const app = await start(day);
    const { listEvents } = await import("@/shared/api/calendar");
    const { calendarRef } = await import("@/shared/api/ref");
    const [holiday] = await listEvents(calendarRef(fence.account, holidays), { start: new Date(`${day}T00:00:00`), end: new Date(`${plus(day, 1)}T00:00:00`) });
    const held = { holiday: () => stands(holidays, holiday.id) };
    const before = await seen("before", held);
    expects(`DELETE ${holidays} ${holiday.id}`);
    await app.remove(holiday);
    expect(app.rows().unsent).toMatchObject([{ isRefused: true, canReturn: true }]);
    await app.refresh();
    expect(app.rows().unsent).toHaveLength(1);
    await app.restore(app.rows().unsent[0].id);
    expect([await seen("after", held), app.rows().unsent, computer.disk.size]).toEqual([before, [], 0]);
  });
});

describe.skipIf(!hasAllAccounts)("a meeting of two test accounts, against real Google", () => {
  const meeting = async (title: string) => {
    const guestCalendar = await secondAccount();
    const day = nextWeek();
    const event = await createEvent(own.primary, day, 9, titled(title), { attendees: [{ email: guestCalendar }, { email: fence.account, responseStatus: "accepted" }] });
    const held = { organizer: () => stands(own.primary, event.id), guest: () => stands(guestCalendar, event.id, guestCalendar) };
    // the copy of a guest comes some seconds later
    await vi.waitFor(async () => expect(await held.guest()).toMatch(/^confirmed/), { timeout: 60_000, interval: 3_000 });
    return { day, event, guest: guestCalendar, held, before: await seen("before", held) };
  };
  const goneAtGuest = (held: { guest: () => Promise<string> }) => vi.waitFor(async () => expect(await held.guest()).toBe("cancelled"), { timeout: 60_000, interval: 3_000 });

  it("the organizer deletes it: it goes from both", async () => {
    const { day, event, held } = await meeting("deletion: a meeting, by its organizer");
    const app = await start(day);
    expects(`DELETE ${own.primary} ${event.id}`);
    await app.remove(app.find(event.id));
    await goneAtGuest(held);
    expect(await seen("after", held)).toEqual({ organizer: "cancelled", guest: "cancelled" });
  });

  it("the guest deletes it: it goes from the guest's calendar alone", async () => {
    const { day, event, guest, held, before } = await meeting("deletion: a meeting, by its guest");
    computer.accounts = [guest];
    const app = await start(day);
    expects(`DELETE ${guest} ${event.id}`);
    await app.remove(app.find(event.id, guest));
    expect(await seen("after", held)).toEqual({ organizer: before.organizer, guest: "cancelled" });
  });

  it("both accounts are in the app: one deletion takes both copies", async () => {
    const { day, event, guest, held } = await meeting("deletion: a meeting of two own accounts");
    computer.accounts = [guest, fence.account];
    const app = await start(day);
    const shown = app.isShown(event.id) ? [guest, fence.account].flatMap((account) => { try { return [app.find(event.id, account)]; } catch { return []; } }) : [];
    expect(shown.length).toBeGreaterThan(0);
    expects(`DELETE ${own.primary} ${event.id}`, `DELETE ${guest} ${event.id}`);
    await app.remove(shown[0]);
    await goneAtGuest(held);
    expect(await seen("after", held)).toEqual({ organizer: "cancelled", guest: "cancelled" });
    expect([app.rows().unsent, computer.disk.size]).toEqual([[], 0]);
  });
});
