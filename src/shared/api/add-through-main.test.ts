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
const bus = vi.hoisted(() => ({ inTauri: true, isMainGone: false, listeners: new Map<string, Set<(payload: unknown) => void>>() }));
vi.mock("./bus", async (original) => ({
  ...(await original<object>()),
  get inTauri() {
    return bus.inTauri;
  },
  broadcast: (name: string, payload: unknown) => {
    if (name === "event-told" && bus.isMainGone) return;
    const sent = JSON.stringify(payload);
    queueMicrotask(() => bus.listeners.get(name)?.forEach((hear) => hear(JSON.parse(sent))));
  },
  subscribe: (name: string, hear: (payload: unknown) => void, listening?: () => void) => {
    const all = bus.listeners.get(name) ?? new Set();
    bus.listeners.set(name, all.add(hear));
    // Tauri registers a listener a moment later: what is sent before is lost
    queueMicrotask(() => listening?.());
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
  [google, fault, bus.inTauri, bus.isMainGone] = [new Map(), undefined, true, false];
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
    await vi.runAllTimersAsync();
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

  it("nobody takes it in five seconds: it was not added, and the same line again is added once", async () => {
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(5_000);
    const error = await first;
    expect(error.message).toBe(t.errors.createFailed);
    openMain();
    const again = addThroughMain({ ...line(), ...error.draft });
    await vi.runAllTimersAsync();
    await again;
    expect(titles()).toEqual(["Lunch"]);
  });

  it("nobody took it, and then Google refuses it: nothing was sent before, so only the reason is told", async () => {
    const first = failure(addThroughMain(line()));
    await vi.advanceTimersByTimeAsync(5_000);
    const { draft } = await first;
    openMain();
    fault = "refused";
    const second = failure(addThroughMain({ ...line(), ...draft }));
    await vi.runAllTimersAsync();
    expect((await second).message).toBe(refused.message);
  });

  it.each([[2_999, ["Lunch"]], [3_001, []], [10_000, []]])("a main window busy for %i ms: what the person was told not to be added is not added later", async (ms, added) => {
    openMain(ms);
    const adding = addThroughMain(line()).then(() => true, () => false);
    await vi.runAllTimersAsync();
    expect(await adding).toBe(added.length > 0);
    expect(titles()).toEqual(added);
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
