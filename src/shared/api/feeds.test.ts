import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "@/shared/i18n";
import { addDays } from "@/shared/lib/date";
import { FEED_ACCOUNT, FEEDS_KEY } from "@/shared/lib/feeds";
import { nextTask } from "@/shared/lib/slices";
import { calendarRef } from "./ref";
import { searchEvents } from "./calendar";
import { downloadFeed, dropFeedCache, dropRemovedFeeds, forgetFeeds, isCalendarText, listFeedEvents, searchFeedEvents } from "./feeds";

const fetchFeed = vi.hoisted(() => vi.fn());
vi.mock("./bridge", async (original) => ({ ...(await original<typeof import("./bridge")>()), fetchFeed }));

const URL = "https://example.com/team.ics";
const FEED_ID = "f1";
const CALENDAR = calendarRef(FEED_ACCOUNT, FEED_ID);
const SAVED = `calm.feedCache.${FEED_ID}`;
const range = { start: new Date(Date.UTC(2026, 10, 1)), end: new Date(Date.UTC(2026, 11, 1)) };

const vevent = (uid: string, summary: string, day: number, extra: string[] = []) => [
  "BEGIN:VEVENT",
  `UID:${uid}`,
  `SUMMARY:${summary}`,
  `DTSTART:202611${String(day).padStart(2, "0")}T090000Z`,
  `DTEND:202611${String(day).padStart(2, "0")}T100000Z`,
  ...extra,
  "END:VEVENT",
];
const ics = (...events: string[][]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flat(), "END:VCALENDAR"].join("\r\n");
const YOGA = ics(vevent("yoga", "Йога", 4, ["LOCATION:Зал на Ленина"]), vevent("match", "Матч", 7, ["DESCRIPTION:Финал кубка"]));

let stored: Map<string, string>;
const newStorage = () => ({
  getItem: vi.fn((k: string) => stored.get(k) ?? null),
  setItem: vi.fn((k: string, v: string) => void stored.set(k, v)),
  removeItem: vi.fn((k: string) => void stored.delete(k)),
});
let storage = newStorage();

const saveFeeds = (...feeds: { id: string; url: string }[]) =>
  stored.set(FEEDS_KEY, JSON.stringify(feeds.map((f) => ({ ...f, name: f.id, color: "#8e63ce" }))));
const subscribe = (url = URL) => saveFeeds({ id: FEED_ID, url });
const OTHER = { id: "other", url: "https://example.com/other.ics" };
const titles = async () => (await listFeedEvents(CALENDAR, range)).map((e) => e.title);
const offline = { kind: "network", message: "offline" };

beforeEach(() => {
  stored = new Map();
  storage = newStorage();
  vi.stubGlobal("localStorage", storage);
  fetchFeed.mockReset();
  forgetFeeds();
  subscribe();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("downloading a subscription", () => {
  it("a calendar file is recognized in any letter case, a web page is not", () => {
    expect(isCalendarText("begin:vcalendar\r\nend:vcalendar")).toBe(true);
    expect(isCalendarText("<html>BEGIN:VEVENT</html>")).toBe(false);
  });

  it("a link to a web page gives a clear error", async () => {
    fetchFeed.mockResolvedValueOnce("<html></html>");
    await expect(downloadFeed(URL)).rejects.toEqual({ kind: "other", message: t.settings.feedNotIcs });
    fetchFeed.mockResolvedValueOnce(YOGA);
    expect((await downloadFeed(URL)).events.map((e) => e.summary)).toEqual(["Йога", "Матч"]);
  });
});

describe("subscription events", () => {
  it("come from the file by the subscription's link, in the subscription calendar", async () => {
    fetchFeed.mockResolvedValue(YOGA);
    const events = await listFeedEvents(CALENDAR, range);
    expect(fetchFeed).toHaveBeenCalledWith(URL);
    expect(events.map((e) => [e.title, e.calendarId, e.account])).toEqual([
      ["Йога", CALENDAR, FEED_ACCOUNT],
      ["Матч", CALENDAR, FEED_ACCOUNT],
    ]);
  });

  it("a deleted subscription has no events and nothing is downloaded", async () => {
    stored.set(FEEDS_KEY, JSON.stringify([{ id: "other", url: URL, name: "Other", color: "#8e63ce" }]));
    expect(await listFeedEvents(CALENDAR, range)).toEqual([]);
    expect(fetchFeed).not.toHaveBeenCalled();
  });

  it("the file is downloaded again after 10 minutes, after a refresh or when the link changes", async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 4, 9), toFake: ["Date"] });
    fetchFeed.mockResolvedValue(YOGA);
    await titles();
    vi.advanceTimersByTime(10 * 60_000 - 1);
    await titles();
    expect(fetchFeed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await titles();
    expect(fetchFeed).toHaveBeenCalledTimes(2);

    forgetFeeds();
    await titles();
    expect(fetchFeed).toHaveBeenCalledTimes(3);

    subscribe("https://example.com/other.ics");
    await titles();
    expect(fetchFeed).toHaveBeenLastCalledWith("https://example.com/other.ics");
    expect(fetchFeed).toHaveBeenCalledTimes(4);
  });

  it("a refresh that brings the same file does not read it anew, a changed link neither", async () => {
    fetchFeed.mockResolvedValue(YOGA);
    await titles();
    // the year around the shown days is laid out after them
    for (let i = 0; i < 100; i++) await nextTask();
    forgetFeeds();
    subscribe("https://example.com/moved.ics");
    const count = vi.spyOn(Date, "UTC");
    expect(await titles()).toEqual(["Йога", "Матч"]);
    expect(count).not.toHaveBeenCalled();
    expect(fetchFeed).toHaveBeenLastCalledWith("https://example.com/moved.ics");
    count.mockRestore();
    await titles();
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });

  it.each(["DTSTAMP:", "dtstamp;X-A=1:"])("a refresh where only the time of writing (%s) is another one is the same file", async (stamp) => {
    const written = (at: string) => YOGA.replaceAll("END:VEVENT", `${stamp}${at}\r\nEND:VEVENT`);
    fetchFeed.mockResolvedValue(written("20261109T080000Z"));
    await titles();
    for (let i = 0; i < 100; i++) await nextTask();
    forgetFeeds();
    fetchFeed.mockResolvedValue(written("20261109T081000Z"));
    const count = vi.spyOn(Date, "UTC");
    expect(await titles()).toEqual(["Йога", "Матч"]);
    expect(count).not.toHaveBeenCalled();
    expect(fetchFeed).toHaveBeenCalledTimes(2);
    count.mockRestore();
  });

  it("a refresh asks for the file anew also when an earlier download is on its way, and the later answer stays", async () => {
    const answers: ((text: string) => void)[] = [];
    fetchFeed.mockImplementation(() => new Promise<string>((done) => answers.push(done)));
    const before = titles();
    forgetFeeds();
    const refreshed = titles();
    expect(answers).toHaveLength(2);
    answers[1](YOGA);
    expect(await refreshed).toEqual(["Йога", "Матч"]);
    answers[0](ics(vevent("old", "Старое", 4)));
    expect(await before).toEqual(["Йога", "Матч"]);
    expect(await titles()).toEqual(["Йога", "Матч"]);
    expect(stored.get(SAVED)).toBe(YOGA);
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });

  it("an answer from before a refresh does not count as a fresh one, nor does its end stop the new download", async () => {
    const answers: ((text: string) => void)[] = [];
    fetchFeed.mockImplementation(() => new Promise<string>((done) => answers.push(done)));
    const before = titles();
    forgetFeeds();
    answers[0](ics(vevent("old", "Старое", 4)));
    expect(await before).toEqual(["Старое"]);
    const [one, two] = [titles(), titles()];
    expect(answers).toHaveLength(2);
    answers[1](YOGA);
    expect(await Promise.all([one, two])).toEqual([["Йога", "Матч"], ["Йога", "Матч"]]);
  });

  it("the answer of an earlier download takes the place of the saved file shown when the refresh failed", async () => {
    stored.set(SAVED, ics(vevent("old", "Старое", 4)));
    const answers: { done: (text: string) => void; fail: (e: unknown) => void }[] = [];
    fetchFeed.mockImplementation(() => new Promise<string>((done, fail) => answers.push({ done, fail })));
    const before = titles();
    forgetFeeds();
    const refreshed = titles();
    answers[1].fail(offline);
    expect(await refreshed).toEqual(["Старое"]);
    await titles();
    expect(answers).toHaveLength(2);
    answers[0].done(YOGA);
    expect(await before).toEqual(["Йога", "Матч"]);
    expect(stored.get(SAVED)).toBe(YOGA);
  });

  it("without network the file in memory is shown before an earlier saved one, and kept for a while", async () => {
    vi.useFakeTimers({ now: new Date(2026, 10, 4, 9), toFake: ["Date"] });
    stored.set(SAVED, ics(vevent("old", "Старое", 4)));
    const large = YOGA.replace("Йога", `Йога${"!".repeat(1_500_000)}`);
    fetchFeed.mockResolvedValueOnce(large);
    expect((await titles())[0]).toContain("Йога");
    forgetFeeds();
    fetchFeed.mockRejectedValue(offline);
    expect((await titles())[0]).toContain("Йога");
    await titles();
    expect(fetchFeed).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10 * 60_000);
    await titles();
    expect(fetchFeed).toHaveBeenCalledTimes(3);
  });

  it.each(["in memory", "saved"])("a download that fails after Refresh was pressed does not keep the refresh from asking: the file is %s", async (kept) => {
    const old = ics(vevent("old", "Старое", 4));
    if (kept === "saved") stored.set(SAVED, old);
    else {
      fetchFeed.mockResolvedValueOnce(old);
      await titles();
      forgetFeeds();
    }
    let fail = (_: unknown) => {};
    fetchFeed.mockImplementationOnce(() => new Promise<string>((_, no) => (fail = no)));
    const before = titles();
    forgetFeeds();
    fail(offline);
    expect(await before).toEqual(["Старое"]);
    fetchFeed.mockResolvedValue(YOGA);
    expect(await titles()).toEqual(["Йога", "Матч"]);
  });

  it("an earlier download that fails after the refresh was answered does not make it ask again", async () => {
    let fail = (_: unknown) => {};
    fetchFeed.mockImplementationOnce(() => new Promise<string>((_, no) => (fail = no)));
    const before = titles();
    forgetFeeds();
    fetchFeed.mockResolvedValue(YOGA);
    await titles();
    fail(offline);
    expect(await before).toEqual(["Йога", "Матч"]);
    await titles();
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });

  it("the end of an earlier download leaves the one of the refresh to all who ask", async () => {
    const answers: ((text: string) => void)[] = [];
    fetchFeed.mockImplementation(() => new Promise<string>((done) => answers.push(done)));
    const before = titles();
    forgetFeeds();
    const refreshed = titles();
    answers[0](YOGA);
    await before;
    const third = titles();
    answers[1](YOGA);
    await Promise.all([refreshed, third]);
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });

  it.each(["removed before a refresh", "removed while its file downloads"])("a subscription %s is not kept in memory: added again, its file is read anew", async (when) => {
    let answer = (_: string) => {};
    fetchFeed.mockImplementationOnce(() => new Promise<string>((done) => (answer = done)));
    const loading = titles();
    if (when.includes("downloads")) saveFeeds(OTHER);
    answer(YOGA);
    await loading;
    for (let i = 0; i < 100; i++) await nextTask();
    saveFeeds(OTHER);
    if (when.includes("refresh")) forgetFeeds();
    subscribe();
    fetchFeed.mockResolvedValue(YOGA);
    const count = vi.spyOn(Date, "UTC");
    expect(await titles()).toEqual(["Йога", "Матч"]);
    expect(count).toHaveBeenCalled();
    count.mockRestore();
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });

  it("another title that speaks of a stamp is another file", async () => {
    fetchFeed.mockResolvedValue(YOGA.replace("SUMMARY:", "SUMMARY:DTSTAMP:1 "));
    await titles();
    forgetFeeds();
    fetchFeed.mockResolvedValue(YOGA.replace("SUMMARY:", "SUMMARY:DTSTAMP:2 "));
    expect((await titles()).join()).toContain("DTSTAMP:2");
  });

  it("a subscription removed while it is searched has no matches", async () => {
    let finish = (_text: string) => {};
    fetchFeed.mockReturnValueOnce(new Promise<string>((resolve) => (finish = resolve)));
    const searching = searchFeedEvents(CALENDAR, "йога", range, 50);
    saveFeeds(OTHER);
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (now += 10));
    finish(YOGA);
    expect(await searching).toEqual({ events: [] });
    clock.mockRestore();
  });

  it("the screen and the reminders that ask at once download the file once", async () => {
    fetchFeed.mockResolvedValue(YOGA);
    expect(await Promise.all([titles(), titles()])).toEqual([["Йога", "Матч"], ["Йога", "Матч"]]);
    expect(fetchFeed).toHaveBeenCalledTimes(1);
  });

  it("two subscriptions asked for at once each show their own file", async () => {
    saveFeeds(OTHER, { id: FEED_ID, url: URL });
    fetchFeed.mockImplementation(async (url: string) => (url === URL ? YOGA : ics(vevent("other", "Другое", 5))));
    const other = async () => (await listFeedEvents(calendarRef(FEED_ACCOUNT, OTHER.id), range)).map((e) => e.title);
    expect(await Promise.all([titles(), other()])).toEqual([["Йога", "Матч"], ["Другое"]]);
  });

  it("a changed file takes the place of the one before, also for the one who is still waiting for that", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 10));
    fetchFeed.mockResolvedValueOnce(ics(...Array.from({ length: 5000 }, (_, i) => vevent(`old${i}`, "Старое", 4))));
    const waiting = titles();
    while (!now) await new Promise((done) => setTimeout(done));
    forgetFeeds();
    fetchFeed.mockResolvedValue(YOGA);
    const refreshed = titles();
    expect(await Promise.all([waiting, refreshed])).toEqual([["Йога", "Матч"], ["Йога", "Матч"]]);
    vi.restoreAllMocks();
  });

  it("without network the last downloaded file is shown and kept for a while", async () => {
    fetchFeed.mockResolvedValueOnce(YOGA);
    await titles();
    forgetFeeds();
    fetchFeed.mockRejectedValue(offline);
    expect(await titles()).toEqual(["Йога", "Матч"]);
    expect(await titles()).toEqual(["Йога", "Матч"]);
    expect(fetchFeed).toHaveBeenCalledTimes(2);
  });

  it("without network and without a saved file the error passes through", async () => {
    fetchFeed.mockRejectedValue(offline);
    await expect(titles()).rejects.toEqual(offline);
    storage.getItem.mockImplementation((k) => {
      if (k === SAVED) throw new Error("storage disabled");
      return stored.get(k) ?? null;
    });
    await expect(titles()).rejects.toEqual(offline);
  });

  it("a web page at the link falls back to the saved file, without one it is a clear error", async () => {
    fetchFeed.mockResolvedValueOnce(YOGA);
    await titles();
    forgetFeeds();
    fetchFeed.mockResolvedValueOnce("<html></html>");
    expect(await titles()).toEqual(["Йога", "Матч"]);
    dropFeedCache(FEED_ID);
    fetchFeed.mockResolvedValueOnce("<html></html>");
    await expect(titles()).rejects.toEqual({ kind: "other", message: t.settings.feedNotIcs });
  });

  it("a file too large for storage is shown but not saved; a full storage doesn't break loading", async () => {
    const padding = (size: number) => `X-PAD:${"x".repeat(size)}`;
    const atLimit = ics(vevent("yoga", "Йога", 4), [padding(0)]);
    const exact = atLimit.replace("X-PAD:", `X-PAD:${"x".repeat(1_500_000 - atLimit.length)}`);
    fetchFeed.mockResolvedValueOnce(exact);
    await titles();
    expect(stored.get(SAVED)).toHaveLength(1_500_000);

    stored.delete(SAVED);
    forgetFeeds();
    fetchFeed.mockResolvedValueOnce(exact + "x");
    expect(await titles()).toEqual(["Йога"]);
    expect(stored.has(SAVED)).toBe(false);

    forgetFeeds();
    storage.setItem.mockImplementationOnce(() => {
      throw new Error("quota exceeded");
    });
    fetchFeed.mockResolvedValueOnce(YOGA);
    expect(await titles()).toEqual(["Йога", "Матч"]);
  });

  it("a removed subscription forgets its file in memory and in storage", async () => {
    fetchFeed.mockResolvedValueOnce(YOGA);
    await titles();
    dropFeedCache(FEED_ID);
    expect(stored.has(SAVED)).toBe(false);
    fetchFeed.mockRejectedValueOnce(offline);
    await expect(titles()).rejects.toEqual(offline);

    storage.removeItem.mockImplementationOnce(() => {
      throw new Error("storage disabled");
    });
    expect(() => dropFeedCache(FEED_ID)).not.toThrow();
  });

  it("a subscription removed while its file downloads leaves nothing in storage", async () => {
    let finish = (_text: string) => {};
    fetchFeed.mockReturnValueOnce(new Promise<string>((resolve) => (finish = resolve)));
    const loading = titles();
    saveFeeds(OTHER);
    dropFeedCache(FEED_ID);
    finish(YOGA);
    await loading;
    expect([...stored.keys()]).toEqual([FEEDS_KEY]);
  });

  it("with several subscriptions the file of each is saved", async () => {
    saveFeeds(OTHER, { id: FEED_ID, url: URL });
    fetchFeed.mockResolvedValue(YOGA);
    await titles();
    await listFeedEvents(calendarRef(FEED_ACCOUNT, OTHER.id), range);
    expect([...stored.keys()]).toEqual([FEEDS_KEY, SAVED, `calm.feedCache.${OTHER.id}`]);
  });

  it("files left behind by removed subscriptions are cleaned up, everything else stays", () => {
    saveFeeds(OTHER, { id: FEED_ID, url: URL });
    const kept = { [SAVED]: YOGA, [`calm.feedCache.${OTHER.id}`]: YOGA, "calm.weekNumbers": "true", "old.calm.feedCache.gone": "1" };
    const left = { "calm.feedCache.gone": YOGA, "calm.feedCache.gone-too": YOGA };
    for (const [key, value] of Object.entries({ ...left, ...kept })) stored.set(key, value);
    vi.stubGlobal("localStorage", Object.assign(Object.create(storage), Object.fromEntries(stored)));
    dropRemovedFeeds();
    expect([...stored.keys()]).toEqual([FEEDS_KEY, ...Object.keys(kept)]);
  });

  it("cleaning up does nothing when storage is disabled", () => {
    vi.stubGlobal("localStorage", null);
    expect(dropRemovedFeeds).not.toThrow();
  });
});

describe("subscription search", () => {
  it("finds the words in title, location and description in any letter case", async () => {
    fetchFeed.mockResolvedValue(YOGA);
    const found = async (query: string, limit = 50) => (await searchFeedEvents(CALENDAR, query, range, limit)).events.map((e) => e.title);
    expect(await found("  ЙОГ ")).toEqual(["Йога"]);
    expect(await found("ленина")).toEqual(["Йога"]);
    expect(await found("кубка")).toEqual(["Матч"]);
    expect(await found("а", 1)).toEqual(["Йога"]);
    expect(await found("бассейн")).toEqual([]);
  });

  it("the app searches a subscription two years around now, without Google", async () => {
    fetchFeed.mockResolvedValue(ics(vevent("old", "Йога давно", 4), vevent("new", "Йога сейчас", 7)).replace("DTSTART:20261104", "DTSTART:20231104").replace("DTEND:20261104", "DTEND:20231104"));
    const now = new Date(Date.UTC(2026, 10, 10));
    expect((await searchEvents(CALENDAR, "йога", now)).events.map((e) => e.title)).toEqual(["Йога сейчас"]);
    expect((await searchEvents(CALENDAR, "йога", new Date(Date.UTC(2025, 5, 1)))).events.map((e) => e.title)).toEqual(["Йога давно", "Йога сейчас"]);
  });

  it("a subscription with more than 2500 matches cuts the search as a Google calendar does", async () => {
    fetchFeed.mockResolvedValue(ics(...["a", "b", "c", "d"].map((uid) => vevent(uid, "Йога", 1, ["RRULE:FREQ=DAILY"]))));
    const { events, completeBefore } = await searchEvents(CALENDAR, "йога", new Date(Date.UTC(2026, 10, 10)));
    expect(events).toHaveLength(2500);
    expect(completeBefore).toBeInstanceOf(Date);
  });

  it("the app finds up to 2500 matches in a subscription, as in Google", async () => {
    fetchFeed.mockResolvedValue(ics(vevent("daily", "Йога", 1, ["RRULE:FREQ=DAILY;COUNT=60"])));
    expect((await searchEvents(CALENDAR, "йога", new Date(Date.UTC(2026, 10, 10)))).events).toHaveLength(60);
  });

  it("with more matches than asked for, gives the earliest and says the rest start at the first one left out", async () => {
    fetchFeed.mockResolvedValue(ics(vevent("daily", "Йога", 1, ["RRULE:FREQ=DAILY;COUNT=5"])));
    const { events, completeBefore } = await searchFeedEvents(CALENDAR, "йога", range, 3);
    expect(events).toHaveLength(3);
    expect(events.every((e) => e.start < (completeBefore as Date))).toBe(true);
    expect(completeBefore).toEqual(addDays(events[0].start, 3));
    expect((await searchFeedEvents(CALENDAR, "йога", range, 5)).completeBefore).toBeUndefined();
  });

  it("an empty query finds nothing and downloads nothing", async () => {
    expect(await searchFeedEvents(CALENDAR, "   ", range, 50)).toEqual({ events: [] });
    expect(fetchFeed).not.toHaveBeenCalled();
  });
});
