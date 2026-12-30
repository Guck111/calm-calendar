import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setLang } from "@/shared/i18n";
import { type Ended, overText } from "./deletion-text";

const copy = (account: string, state: "done" | "needs_you" | "waiting") => ({ calendarId: `${account}\u0000${account}`, id: "e", state });
const ended = (over: Omit<Ended["over"], "at">, title = "Dentist", states: ("done" | "needs_you" | "waiting")[] = ["done", "done", "needs_you"]): string =>
  overText({ id: "1", kind: "delete", scope: "this", before: { title, from: { day: "2027-01-11" } }, copies: states.map((state, i) => copy(`${"abc"[i]}@x`, state)) as Ended["copies"], over: { at: 1, ...over } } as Ended);

describe("how a deletion ended, in words", () => {
  beforeAll(() => setLang("en"));
  afterAll(() => setLang("ru"));

  it("names the accounts where it was deleted and where not", () => {
    expect(ended({ why: "partly" })).toBe("“Dentist” was deleted in a@x, b@x, not in c@x: Google didn't allow it");
  });

  it("another event in one of the accounts: names those where it is gone", () => {
    expect(ended({ why: "series" }, "Dentist", ["done", "waiting"])).toBe("“Dentist” was deleted in a@x, not in b@x: there is another event there now");
    expect(ended({ why: "series" }, "Dentist", ["waiting", "waiting"])).toBe("“Dentist” wasn't deleted: it was made a repeating event");
  });

  it("tells a day, and a time only when there is one", () => {
    expect(ended({ why: "rescheduled", to: { day: "2027-01-13" } })).toBe("“Dentist” was deleted. It had been moved in Google: Wed, 13 January, All day");
    expect(ended({ why: "moved", to: { at: new Date(2027, 0, 12, 10).getTime() } }, "", ["waiting"])).toMatch(/^“\(no title\)” wasn't deleted: the series was moved \(Tue, 12 January, 10:00/);
  });
});
