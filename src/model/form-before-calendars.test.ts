// The form of a new event opened right after the start, before the list of calendars has come: it goes to the calendar it
// shows once there is one
import { allSettled, fork, type Scope } from "effector";
import { describe, expect, it, vi } from "vitest";
import type { AccessRole, EventDraft } from "@/shared/api/types";
import { t } from "@/shared/i18n";
import { calendarsRequested, fetchCalendarsFx } from "./calendars";
import { $draft, $editorError, createClicked, draftChanged, draftOpened, editorClosed, eventOpened, saveClicked, saveFx, slotClicked } from "./editor";
import { newDraft } from "./event-draft";
import { fetchStatusFx, sessionLost, signInFx } from "./auth";

const [MINE, FAMILY, WORK] = ["me@x\u0000primary", "me@x\u0000family", "work@x\u0000primary"];
const calendar = (id: string, accessRole: AccessRole = "owner") => ({ id, account: id.split("\u0000")[0], accessRole, selected: true }) as never;

const start = () => {
  const saves = vi.fn(async (_: { draft: EventDraft }) => undefined);
  let calendars: never[] = [];
  const scope = fork({ handlers: [[saveFx, saves], [fetchCalendarsFx, async () => ({ calendars, failed: [], lost: [] })]] as never });
  let id = 0;
  const calendarsCome = async (...list: never[]) => {
    calendars = list;
    await allSettled(fetchCalendarsFx, { scope, params: { accounts: ["me@x", "work@x"], id: id++ } });
  };
  return { scope, saves, calendarsCome };
};
const type = (scope: Scope, patch: Partial<EventDraft>) => allSettled(draftChanged, { scope, params: patch });
const calendarIn = (scope: Scope) => scope.getState($draft)?.calendarId;

const AT = new Date(2026, 10, 4, 14);
/** quick add, Ctrl+K and the widget send the form a draft with no calendar when their own list has not come */
const sent = (): EventDraft => ({ ...newDraft("", AT, false), title: "Plan the trip" });

describe("the form of a new event opened before the calendars came", () => {
  it.each<[string, (scope: Scope) => Promise<unknown>]>([
    ["with the button", (scope) => allSettled(createClicked, { scope })],
    ["at an empty time", (scope) => allSettled(slotClicked, { scope, params: { start: AT } })],
    ["from quick add, Ctrl+K or the widget", (scope) => allSettled(draftOpened, { scope, params: sent() })],
  ])("%s: it is saved to the first calendar, with what was typed", async (_, open) => {
    const { scope, saves, calendarsCome } = start();
    await open(scope);
    await type(scope, { title: "Plan the trip", description: "Tickets", startTime: "16:00" });
    await calendarsCome(calendar(MINE), calendar(WORK));
    await allSettled(saveClicked, { scope });
    expect(saves).toHaveBeenCalledTimes(1);
    expect(saves.mock.calls[0][0].draft).toMatchObject({ calendarId: MINE, title: "Plan the trip", description: "Tickets", startTime: "16:00" });
  });

  it("Save pressed too early says there is no calendar; the message goes when they come", async () => {
    const { scope, saves, calendarsCome } = start();
    await allSettled(createClicked, { scope });
    await allSettled(saveClicked, { scope });
    expect(scope.getState($editorError)).toBe(t.errors.noWritableCalendar);
    await calendarsCome(calendar(MINE));
    expect(scope.getState($editorError)).toBeNull();
    await allSettled(saveClicked, { scope });
    expect(saves).toHaveBeenCalledTimes(1);
  });

  it("a calendar the person chose stays when the list comes again, with another account first", async () => {
    const { scope, calendarsCome } = start();
    await allSettled(createClicked, { scope });
    await calendarsCome(calendar(MINE), calendar(FAMILY));
    await type(scope, { calendarId: FAMILY });
    await calendarsCome(calendar(WORK), calendar(MINE), calendar(FAMILY));
    expect(calendarIn(scope)).toBe(FAMILY);
  });

  it("the calendar shown stays also when the one of a slow account comes later and goes first", async () => {
    const { scope, calendarsCome } = start();
    await allSettled(createClicked, { scope });
    await calendarsCome(calendar(WORK));
    expect(calendarIn(scope)).toBe(WORK);
    await calendarsCome(calendar(MINE), calendar(WORK));
    expect(calendarIn(scope)).toBe(WORK);
  });

  it("only calendars to read: the message stays, nothing is saved; the first one to write to is taken", async () => {
    const { scope, saves, calendarsCome } = start();
    await allSettled(createClicked, { scope });
    await calendarsCome(calendar(MINE, "reader"));
    await allSettled(saveClicked, { scope });
    expect(scope.getState($editorError)).toBe(t.errors.noWritableCalendar);
    expect(saves).not.toHaveBeenCalled();
    await calendarsCome(calendar(MINE, "reader"), calendar(WORK, "writer"));
    expect(calendarIn(scope)).toBe(WORK);
  });

  it("the sign-in had expired: after a new one it goes to the calendars of that account", async () => {
    let signedIn = false;
    const scope = fork({
      handlers: [
        [fetchStatusFx, async () => ({ clientSource: "file", accounts: [{ email: "me@x", signedIn, features: [] }] })],
        [signInFx, async () => { signedIn = true; return "me@x"; }],
        [fetchCalendarsFx, async () => ({ calendars: signedIn ? [calendar(MINE)] : [], failed: [], lost: [] })],
      ] as never,
    });
    await allSettled(sessionLost, { scope });
    await allSettled(createClicked, { scope });
    await type(scope, { title: "Plan the trip" });
    await allSettled(signInFx, { scope, params: undefined });
    await allSettled(calendarsRequested, { scope });
    expect(scope.getState($draft)).toMatchObject({ calendarId: MINE, title: "Plan the trip" });
  });

  it("a draft that comes with no calendar when they are here already gets the first one", async () => {
    const { scope, calendarsCome } = start();
    await calendarsCome(calendar(MINE));
    await allSettled(draftOpened, { scope, params: sent() });
    expect(scope.getState($draft)).toMatchObject({ calendarId: MINE, title: "Plan the trip" });
  });

  it("closed before they came, it does not open again; an event looked at keeps its calendar", async () => {
    const { scope, calendarsCome } = start();
    await allSettled(createClicked, { scope });
    await allSettled(editorClosed, { scope });
    await calendarsCome(calendar(MINE));
    expect(scope.getState($draft)).toBeNull();
    await allSettled(eventOpened, { scope, params: { id: "e1", calendarId: WORK, account: "work@x", title: "Call", start: AT, end: AT, allDay: false } as never });
    await calendarsCome(calendar(FAMILY));
    expect(calendarIn(scope)).toBe(WORK);
  });
});
