import { beforeEach, describe, expect, it, vi } from "vitest";

const googleRequest = vi.fn();
vi.mock("./bridge", () => ({
  googleRequest: (...args: unknown[]) => googleRequest(...args),
  isAppError: (e: unknown) => typeof e === "object" && e !== null && "kind" in e,
}));

const { queryBusy } = await import("./freebusy");

const ME = "me@gmail.com";
const range = { start: new Date("2026-11-11T00:00:00+01:00"), end: new Date("2026-11-19T00:00:00+01:00") };

beforeEach(() => googleRequest.mockReset());

describe("busy time of people", () => {
  it("is asked from the event's account for the given days", async () => {
    googleRequest.mockResolvedValue({ calendars: {} });
    await queryBusy(ME, ["anna@example.com", "ivan@example.com"], range);
    expect(googleRequest).toHaveBeenCalledWith(ME, "POST", "/calendar/v3/freeBusy", undefined, {
      timeMin: "2026-11-10T23:00:00.000Z",
      timeMax: "2026-11-18T23:00:00.000Z",
      items: [{ id: "anna@example.com" }, { id: "ivan@example.com" }],
    });
  });

  it("comes back as moments in time, per person", async () => {
    googleRequest.mockResolvedValue({
      calendars: {
        "anna@example.com": { busy: [{ start: "2026-11-11T13:00:00Z", end: "2026-11-11T14:00:00Z" }] },
        "ivan@example.com": { busy: [] },
      },
    });
    expect(await queryBusy(ME, ["anna@example.com", "ivan@example.com"], range)).toEqual({
      "anna@example.com": [{ start: new Date("2026-11-11T13:00:00Z"), end: new Date("2026-11-11T14:00:00Z") }],
      "ivan@example.com": [],
    });
  });

  it("is unknown for a person Google will not tell about, or does not mention at all", async () => {
    googleRequest.mockResolvedValue({
      calendars: { "bob@other.org": { errors: [{ domain: "global", reason: "notFound" }], busy: [] } },
    });
    expect(await queryBusy(ME, ["bob@other.org", "eve@other.org"], range)).toEqual({
      "bob@other.org": "unknown",
      "eve@other.org": "unknown",
    });
  });

  it("Google answers with the address in its own letter case: the person is still found", async () => {
    googleRequest.mockResolvedValue({ calendars: { "anna@example.com": { busy: [] } } });
    expect(await queryBusy(ME, ["Anna@Example.com"], range)).toEqual({ "Anna@Example.com": [] });
  });

  it("nobody to ask about: no request", async () => {
    expect(await queryBusy(ME, [], range)).toEqual({});
    expect(googleRequest).not.toHaveBeenCalled();
  });
});
