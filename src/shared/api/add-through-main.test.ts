// A new event asked for in a small window and added by the main one, over the messages between them
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/shared/i18n";
import { addAsked, addThroughMain } from "./add-through-main";
import { saveEvent } from "./event-save";
import { changesSent, forgetMovesOfOthers } from "./write-queue";
import { calendarRef } from "./ref";
import type { AppError, EventDraft } from "./types";

const googleRequest = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), googleRequest }));
const bus = vi.hoisted(() => ({ inTauri: true, isMainGone: false, isRefused: false, isUnheard: false, registersIn: 0, listeners: new Map<string, Set<(payload: unknown) => void>>() }));
vi.mock("./bus", async (original) => ({
  ...(await original<object>()),
  get inTauri() {
    return bus.inTauri;
  },
  broadcast: (name: string, payload: unknown) => {
    // a window that falls has said at once that it took the event
    if (name === "event-told" && bus.isUnheard) return;
    if (name === "event-told" && bus.isMainGone && !(payload as { isTaken?: true }).isTaken) return;
    const sent = JSON.stringify(payload);
    queueMicrotask(() => bus.listeners.get(name)?.forEach((hear) => hear(JSON.parse(sent))));
  },
  subscribe: (name: string, hear: (payload: unknown) => void, listening?: (isHeard: boolean) => void) => {
    const all = bus.listeners.get(name) ?? new Set();
    bus.listeners.set(name, all);
    // Tauri registers a listener a moment later, or refuses it: what is sent before is lost
    const register = () => {
      if (!bus.isRefused) all.add(hear);
      listening?.(!bus.isRefused);
    };
    if (bus.registersIn) setTimeout(register, bus.registersIn);
    else queueMicrotask(register);
    return () => all.delete(hear);
  },
}));

const HOME = calendarRef("me@example.com", "home");
const line = (title = "Lunch"): EventDraft => ({ calendarId: HOME, title, allDay: false, startDate: "2027-01-13", startTime: "13:00", endDate: "2027-01-13", endTime: "14:00", location: "", description: "", recurrence: [] });
type Stored = { id: string; summary: string };
let google: Map<string, Stored>;
/** what goes wrong with the next request that makes an event */
let fault: "lost" | "refused" | "slow" | undefined;
let answerNow: () => void;
const lost: AppError = { kind: "network", message: "offline" };
const refused: AppError = { kind: "google", status: 403, message: "403: Forbidden" };

const openMain = (isBusyFor = 0): void => {
  const hear = (asked: unknown) => void setTimeout(() => void addAsked(asked as Parameters<typeof addAsked>[0], (draft) => saveEvent(draft)), isBusyFor);
  bus.listeners.set("event-asked", new Set([hear]));
};
const failure = async (adding: Promise<void>): Promise<AppError> => adding.then(() => expect.unreachable(), (e: AppError) => e);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-11T12:00:00Z"));
  [google, fault, bus.inTauri, bus.isMainGone, bus.isRefused, bus.isUnheard, bus.registersIn] = [new Map(), undefined, true, false, false, false, 0];
  bus.listeners.clear();
  forgetMovesOfOthers([]);
  googleRequest.mockReset().mockImplementation(async (...request: [account: string, method: string, path: string, query: unknown, body?: Stored]) => {
    const [, method, path, , body] = request;
    const id = /events\/(\w+)$/.exec(path)?.[1];
    if (method === "GET") return google.get(id as string);
    if (method === "PATCH") return void google.set(id as string, { ...(google.get(id as string) as Stored), ...body });
    const now = fault;
    fault = undefined;
    if (now === "refused") throw refused;
    if (google.has(body?.id as string)) throw { kind: "google", status: 409, message: "409" };
    google.set(body?.id as string, body as Stored);
    if (now === "lost") throw lost;
    if (now === "slow") await new Promise<void>((done) => (answerNow = done));
    return body;
  });
});
afterEach(() => void vi.useRealTimers());

const titles = () => [...google.values()].map(({ summary }) => summary);

describe("a new event from the widget or the quick add window", () => {
  it("is added by the main window, and nothing is left waiting", async () => {
    openMain();
    const adding = addThroughMain(line());
    await vi.advanceTimersByTimeAsync(10);
    await adding;
    expect(titles()).toEqual(["Lunch"]);
    expect(vi.getTimerCount()).toBe(0);
    expect(bus.listeners.get("event-told")?.size).toBe(0);
  });

  it("in a browser, without a main window, goes to Google from the page", async () => {
    bus.inTauri = false;
    await addThroughMain(line());
    expect(titles()).toEqual(["Lunch"]);
  });

  it("two lines at once each hear of their own", async () => {
    openMain();
    fault = "refused";
    const adding = [failure(addThroughMain(line("Lunch"))), addThroughMain(line("Call"))];
    await vi.runAllTimersAsync();
    expect(await adding[0]).toMatchObject(refused);
    await adding[1];
    expect(titles()).toEqual(["Call"]);
  });

  it("the answer of Google is lost: the person is told, and the same line again is the same event", async () => {
    openMain();
    fault = "lost";
    const first = failure(addThroughMain(line()));
    await vi.runAllTimersAsync();
    const error = await first;
    expect(error.message).toBe(t.errors.mayBeAdded("offline"));
    const again = addThroughMain({ ...line(), ...error.draft });
    await vi.runAllTimersAsync();
    await again;
    expect(titles()).toEqual(["Lunch"]);
  });

  it("nobody answers in five seconds: it may have been added, and the same line again is one event", async () => {
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await first;
    expect(error).toMatchObject({ kind: "timeout", message: t.errors.mayBeAdded(t.errors.mainSilent) });
    expect(googleRequest).not.toHaveBeenCalled();
    openMain();
    const again = addThroughMain({ ...line(), ...error.draft });
    await vi.runAllTimersAsync();
    await again;
    expect(titles()).toEqual(["Lunch"]);
  });

  it("it was added, but no answer was heard: the same line again, corrected in the form, is one event with the correction", async () => {
    openMain();
    bus.isUnheard = true;
    const first = failure(addThroughMain(line()));
    await vi.runAllTimersAsync();
    const error = await first;
    expect(error.message).toBe(t.errors.mayBeAdded(t.errors.mainSilent));
    expect(titles()).toEqual(["Lunch"]);
    bus.isUnheard = false;
    const again = addThroughMain({ ...line(), ...error.draft });
    await vi.runAllTimersAsync();
    await again;
    expect(titles()).toEqual(["Lunch"]);
    await saveEvent({ ...line("Late lunch"), ...error.draft });
    expect(titles()).toEqual(["Late lunch"]);
  });

  it("nobody answered, and then Google refuses it: the first try may still be there", async () => {
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(5_000);
    const { draft } = await first;
    openMain();
    fault = "refused";
    const second = failure(addThroughMain({ ...line(), ...draft }));
    await vi.runAllTimersAsync();
    expect((await second).message).toBe(t.errors.mayBeAdded(refused.message));
  });

  it.each([[3_000, ["Lunch"]], [3_001, []], [10_000, []]])("a main window busy for %i ms: a request it comes to too late is not taken", async (ms, added) => {
    openMain(ms);
    const adding = addThroughMain(line()).then(() => true, () => false);
    await vi.runAllTimersAsync();
    expect(await adding).toBe(added.length > 0);
    expect(titles()).toEqual(added);
  });

  it("the answers can be heard only after four seconds: the request is as old as its message, and is taken", async () => {
    openMain();
    bus.registersIn = 4_000;
    const adding = addThroughMain(line());
    await vi.runAllTimersAsync();
    await adding;
    expect(titles()).toEqual(["Lunch"]);
  });

  it("the answers cannot be heard: nothing is asked for, the person is told at once, and the form has nothing to take out of Google", async () => {
    openMain();
    bus.isRefused = true;
    const adding = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(10);
    const error = await adding;
    expect(error).toMatchObject({ kind: "timeout", message: t.errors.createFailed });
    expect(titles()).toEqual([]);
    googleRequest.mockClear();
    await saveEvent({ ...line(), ...error.draft, calendarId: calendarRef("me@example.com", "work") });
    expect(googleRequest.mock.calls.map(([, method]) => method)).toEqual(["POST"]);
  });

  it("the clock is set back while the main window is busy: a request the person was told of as lost is not taken", async () => {
    openMain(10_000);
    const adding = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await adding).message).toBe(t.errors.mayBeAdded(t.errors.mainSilent));
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.runAllTimersAsync();
    expect(titles()).toEqual([]);
  });

  it("an answer to an earlier try does not end a later one", async () => {
    const asked: { id: string }[] = [];
    bus.listeners.set("event-asked", new Set([(one: unknown) => void asked.push(one as { id: string })]));
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(5_000);
    const second = failure(addThroughMain({ ...line(), ...(await first).draft }));
    await vi.advanceTimersByTimeAsync(10);
    const tell = (told: object) => bus.listeners.get("event-told")?.forEach((hear) => hear(told));
    tell({ id: asked[0].id, error: refused });
    tell({ id: asked[1].id, error: lost });
    expect(await second).toMatchObject(lost);
  });

  it("an answer was lost, and then nobody takes the same line: the first event may still be there", async () => {
    openMain();
    fault = "lost";
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(10);
    const { draft } = await first;
    bus.listeners.delete("event-asked");
    const second = failure(addThroughMain({ ...line(), ...draft }));
    await vi.runAllTimersAsync();
    expect((await second).message).toBe(t.errors.mayBeAdded(t.errors.mainSilent));
  });

  it("an answer was lost, and then the answers cannot be heard: the first event may still be there", async () => {
    openMain();
    fault = "lost";
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(10);
    const { draft } = await first;
    bus.isRefused = true;
    const second = failure(addThroughMain({ ...line(), ...draft }));
    await vi.runAllTimersAsync();
    expect((await second).message).toBe(t.errors.mayBeAdded(t.errors.mainSilent));
  });

  it("whatever is lost, late or refused: one line is one event, and what was said not to be added is not there", async () => {
    let seed = 5;
    const pick = <T>(list: T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length];
    for (let run = 0; run < 300; run++) {
      google = new Map();
      forgetMovesOfOthers([]);
      let left: Partial<EventDraft> | undefined;
      const chain: unknown[] = [];
      for (let attempt = 0; attempt < 4; attempt++) {
        bus.listeners.clear();
        const busyFor = pick([0, 0, 2_000, 4_000, 9_000]);
        fault = pick<typeof fault>([undefined, "lost", "refused"]);
        const isMainThere = pick([true, true, false]);
        bus.isMainGone = pick([false, false, false, true]);
        bus.isUnheard = pick([false, false, false, true]);
        if (isMainThere) openMain(busyFor);
        chain.push({ busyFor, fault, isMainThere, isGone: bus.isMainGone, isUnheard: bus.isUnheard });
        const adding = addThroughMain({ ...line(), ...left }).then(() => undefined, (e: AppError) => e);
        await vi.runAllTimersAsync();
        const error = await adding;
        chain.push(error?.message ?? "added");
        expect(titles().length, JSON.stringify(chain)).toBeLessThan(2);
        if (!error) expect(titles(), JSON.stringify(chain)).toEqual(["Lunch"]);
        else if (!/могло/.test(error.message)) expect(titles(), JSON.stringify(chain)).toEqual([]);
        left = { ...left, ...error?.draft };
        if (!error) break;
      }
    }
  });

  it("a slow Google is waited for", async () => {
    openMain();
    fault = "slow";
    let isDone = false;
    void addThroughMain(line()).then(() => (isDone = true));
    await vi.advanceTimersByTimeAsync(100_000);
    expect(isDone).toBe(false);
    answerNow();
    await vi.runAllTimersAsync();
    expect(isDone).toBe(true);
  });

  it("the main window takes it and falls: after three minutes the person is told that it may be there, and the same line again, corrected in the form, is one event", async () => {
    openMain();
    fault = "slow";
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(10);
    bus.isMainGone = true;
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    const error = await first;
    expect(error.message).toBe(t.errors.mayBeAdded(t.errors.mainSilent));
    answerNow();
    await saveEvent({ ...line("Late lunch"), ...error.draft });
    expect(titles()).toEqual(["Late lunch"]);
  });

  it("the end of the app waits for the small window too, while nobody has taken its event", async () => {
    void addThroughMain(line()).catch(() => {});
    let isSent = false;
    const sent = changesSent().then(() => (isSent = true));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(isSent).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(sent).resolves.toBe(true);
  });

  it("the end of the app waits for it", async () => {
    openMain();
    fault = "slow";
    void addThroughMain(line());
    await vi.advanceTimersByTimeAsync(10);
    let isSent = false;
    const sent = changesSent().then(() => (isSent = true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(isSent).toBe(false);
    answerNow();
    await vi.advanceTimersByTimeAsync(0);
    await expect(sent).resolves.toBe(true);
  });
});
