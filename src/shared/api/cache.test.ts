import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppError } from "./types";

const googleRequest = vi.fn();
vi.mock("./bridge", () => ({
  googleRequest: (...args: unknown[]) => googleRequest(...args),
  isAppError: (e: unknown) => typeof e === "object" && e !== null && "kind" in e,
}));

const { cacheKey, clearCache, markOnline, onConnectionChange, recall, remember, savedAnswersShown } = await import("./cache");
const { pageBatch, readWithCache } = await import("./calendar");

const network: AppError = { kind: "network", message: "offline" };

beforeEach(() => {
  clearCache();
  markOnline();
  googleRequest.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe("saved responses", () => {
  it("are found by path and query", () => {
    remember(cacheKey("/calendar/v3/x", { a: "1" }), { items: [1] }, 1000);
    expect(recall(cacheKey("/calendar/v3/x", { a: "1" }))).toEqual({ at: 1000, body: { items: [1] } });
    expect(recall(cacheKey("/calendar/v3/x", { a: "2" }))).toBeUndefined();
  });

  it("keep only the latest 80 requests", () => {
    for (let i = 0; i < 85; i++) remember(`k${i}`, i, i);
    expect(recall("k4")).toBeUndefined();
    expect(recall("k5")?.body).toBe(5);
    expect(recall("k84")?.body).toBe(84);
  });
});

describe("reading with a fallback", () => {
  it("reports the oldest saved page even when it is between two more recent pages", async () => {
    const pages = pageBatch();
    for (const at of [2000, 1000, 3000]) {
      const query = { pageToken: String(at) };
      remember(`me|${cacheKey("/events", query)}`, { items: [] }, at);
      googleRequest.mockRejectedValueOnce(network);
      await pages.whole((read) => read("me", "/events", query));
    }
    expect(pages.ageByAccount()).toEqual({ cachedAt: { me: 1000 } });
  });

  it("reports the oldest saved page of each account", async () => {
    const pages = pageBatch();
    for (const [account, at] of [["me", 2000], ["work", 3000], ["me", 1000]] as const) {
      const query = { pageToken: String(at) };
      remember(`${account}|${cacheKey("/events", query)}`, { items: [] }, at);
      googleRequest.mockRejectedValueOnce(network);
      await pages.whole((read) => read(account, "/events", query));
    }
    expect(pages.ageByAccount()).toEqual({ cachedAt: { me: 1000, work: 3000 } });
    expect(pageBatch().ageByAccount()).toStrictEqual({});
  });

  it("leaves out the saved pages of a read that failed on a later page", async () => {
    const pages = pageBatch();
    remember(`me|${cacheKey("/events", { pageToken: "1" })}`, { items: [] }, 1000);
    remember(`work|${cacheKey("/events", { pageToken: "1" })}`, { items: [] }, 3000);
    googleRequest.mockRejectedValue(network);
    const pageByPage = (account: string) => pages.whole(async (read) => {
      await read(account, "/events", { pageToken: "1" });
      return read(account, "/events", { pageToken: "2" });
    });
    await expect(pageByPage("me")).rejects.toEqual(network);
    remember(`work|${cacheKey("/events", { pageToken: "2" })}`, { items: [] }, 2000);
    await pageByPage("work");
    expect(pages.ageByAccount()).toEqual({ cachedAt: { work: 2000 } });
  });

  it("remembers a live answer", async () => {
    googleRequest.mockResolvedValueOnce({ items: ["live"] });
    expect(await readWithCache("me@example.com", "/calendar/v3/p", { q: "1" })).toEqual({ items: ["live"] });
    expect(recall(`me@example.com|${cacheKey("/calendar/v3/p", { q: "1" })}`)?.body).toEqual({ items: ["live"] });
  });

  it("without network returns the saved answer and reports when it is from", async () => {
    remember(`me@example.com|${cacheKey("/calendar/v3/p", { maxResults: "1" })}`, { items: ["saved"] }, 5000);
    const seen: (number | null)[] = [];
    const off = onConnectionChange((at) => seen.push(at));
    googleRequest.mockRejectedValueOnce(network);
    expect(await readWithCache("me@example.com", "/calendar/v3/p", { maxResults: "1" })).toEqual({ items: ["saved"] });
    googleRequest.mockResolvedValueOnce({ items: [] });
    await readWithCache("me@example.com", "/calendar/v3/p", { maxResults: "1" });
    off();
    expect(seen).toEqual([5000, null]);
  });

  it("a sign-in the computer does not give out returns the saved answer too, without saying there is no network", async () => {
    remember(`me@example.com|${cacheKey("/calendar/v3/p", {})}`, { items: ["saved"] }, 5000);
    const seen: (number | null)[] = [];
    const off = onConnectionChange((at) => seen.push(at));
    googleRequest.mockRejectedValue({ kind: "unavailable", message: "" });
    const before = savedAnswersShown();
    expect(await readWithCache("me@example.com", "/calendar/v3/p", {})).toEqual({ items: ["saved"] });
    const pages = pageBatch();
    expect(await pages.whole((read) => read("me@example.com", "/calendar/v3/p", {}))).toEqual({ items: ["saved"] });
    off();
    expect(pages.ageByAccount()).toEqual({ cachedAt: { "me@example.com": 5000 } });
    expect(savedAnswersShown()).toBe(before + 2);
    expect(seen).toEqual([]);
  });

  it("passes other errors and misses through", async () => {
    remember(`me@example.com|${cacheKey("/calendar/v3/p", {})}`, { items: [] });
    googleRequest.mockRejectedValueOnce({ kind: "not_signed_in", message: "" });
    await expect(readWithCache("me@example.com", "/calendar/v3/p", {})).rejects.toMatchObject({ kind: "not_signed_in" });
    googleRequest.mockRejectedValueOnce(network);
    await expect(readWithCache("me@example.com", "/calendar/v3/other", {})).rejects.toMatchObject({ kind: "network" });
  });

  it("keeps answers of different accounts apart", async () => {
    googleRequest.mockResolvedValueOnce({ items: ["mine"] });
    await readWithCache("me@example.com", "/calendar/v3/users/me/calendarList", {});
    googleRequest.mockRejectedValueOnce(network);
    // the second account has the same path but no saved response: other accounts' calendars are not shown
    await expect(readWithCache("work@example.com", "/calendar/v3/users/me/calendarList", {})).rejects.toMatchObject({
      kind: "network",
    });
    expect(googleRequest).toHaveBeenLastCalledWith("work@example.com", "GET", "/calendar/v3/users/me/calendarList", {});
  });
});

describe("overlapping reads of the same page", () => {
  const read = () => readWithCache("me", "/events", { pageToken: "page" });

  it("releases the page key only after the last outstanding read settles, including on failure", async () => {
    const key = `me|${cacheKey("/events", { pageToken: "page" })}`;
    const removed = vi.spyOn(Map.prototype, "delete");
    let finish!: () => void;
    googleRequest.mockImplementationOnce(() => new Promise<object>((done) => { finish = () => done({}); }));
    const first = read();
    googleRequest.mockRejectedValueOnce(network);
    await expect(read()).rejects.toEqual(network);
    expect(removed).not.toHaveBeenCalledWith(key);
    finish();
    await first;
    expect(removed).toHaveBeenCalledWith(key);
    removed.mockClear();
    googleRequest.mockRejectedValueOnce(network);
    await read();
    expect(removed).toHaveBeenCalledWith(key);
  });

  it("keeps the newest successful request for offline use even in the same millisecond", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1234);
    let resolve!: (body: string) => void;
    googleRequest.mockImplementationOnce(() => new Promise<string>((done) => { resolve = done; }));
    const first = read();
    googleRequest.mockResolvedValueOnce("new");
    expect(await read()).toBe("new");
    resolve("old");
    expect(await first).toBe("old");
    googleRequest.mockRejectedValueOnce(network);
    expect(await read()).toBe("new");
  });

  it("keeps the first successful response when the later request fails", async () => {
    let resolve!: (body: string) => void;
    googleRequest.mockImplementationOnce(() => new Promise<string>((done) => { resolve = done; }));
    const first = read();
    googleRequest.mockRejectedValueOnce(network);
    await expect(read()).rejects.toEqual(network);
    resolve("only answer");
    await first;
    googleRequest.mockRejectedValueOnce(network);
    expect(await read()).toBe("only answer");
  });

  it("keeps a replacement request alive when a pre-clear read finishes", async () => {
    let finish!: (body: string) => void;
    let replace!: (body: string) => void;
    googleRequest
      .mockImplementationOnce(() => new Promise<string>((done) => { finish = done; }))
      .mockImplementationOnce(() => new Promise<string>((done) => { replace = done; }));
    const first = read();
    clearCache();
    const second = read();
    finish("old");
    await first;
    replace("replacement");
    await second;
    googleRequest.mockRejectedValueOnce(network);
    expect(await read()).toBe("replacement");
  });

  it("does not restore a page cleared while its request was pending", async () => {
    googleRequest.mockResolvedValueOnce("old");
    const pending = read();
    clearCache();
    await pending;
    googleRequest.mockRejectedValueOnce(network);
    await expect(read()).rejects.toEqual(network);
  });
});
