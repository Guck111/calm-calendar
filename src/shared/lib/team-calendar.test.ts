import { describe, expect, it } from "vitest";
import { calendarRef } from "@/shared/api/ref";
import { isDeclined } from "@/shared/api/attendance";
import { toCalendarEvent, type RawEvent } from "@/shared/api/google-events";
import { oneCopyPerMeeting } from "@/shared/api/load";
import type { Attendee, Calendar, CalendarEvent } from "@/shared/api/types";
import { findConflicts, longestTravel, takesTime, travelOf } from "./conflicts";
import { freeSlots } from "./free";

const A = "anna@example.com";
const B = "ben@example.com";
const TEAM = "c_1f2e3d@group.calendar.google.com";
const day = new Date(2026, 10, 9);
const at = (h: number) => new Date(2026, 10, 9, h);

type Answers = Record<string, Attendee["responseStatus"]>;
type Shown = { account: string; googleId: string; owned?: true };

const primaryOf = (account: string): Shown => ({ account, googleId: account, owned: true });
const ownTeam = (account: string): Shown => ({ account, googleId: TEAM, owned: true });
const othersTeam = (account: string): Shown => ({ account, googleId: TEAM });

const calendar = ({ account, googleId, owned }: Shown): Calendar => ({
  id: calendarRef(account, googleId),
  googleId,
  account,
  name: googleId,
  color: "#000",
  textColor: "#fff",
  accessRole: "owner",
  primary: googleId === account,
  selected: true,
  defaultReminders: [],
  ...(owned ? { owned } : {}),
});

const teamMeeting = ({ account, googleId }: Shown, answers: Answers, over: Partial<RawEvent> = {}): CalendarEvent | null => {
  const raw = {
    id: "meeting",
    iCalUID: "meeting@google.com",
    summary: "Planning",
    creator: { email: A, ...(googleId === A ? { self: true } : {}) },
    organizer: { email: TEAM, displayName: "Team", ...(googleId === TEAM ? { self: true } : {}) },
    start: { dateTime: at(10).toISOString() },
    end: { dateTime: at(11).toISOString() },
    attendees: Object.entries(answers).map(([email, responseStatus]) => ({
      email,
      responseStatus,
      ...(email === googleId ? { self: true } : {}),
    })),
    ...over,
  };
  return toCalendarEvent(calendarRef(account, googleId), raw);
};

const marked = (shown: Shown[], answers: Answers, over: (c: Shown) => Partial<CalendarEvent>): CalendarEvent[] =>
  oneCopyPerMeeting(
    shown.flatMap((c) => {
      const e = c.googleId === TEAM || c.googleId in answers ? teamMeeting(c, answers) : null;
      return e ? [{ ...e, ...over(c) }] : [];
    }),
    shown.map(calendar),
  );

const copies = (shown: Shown[], answers: Answers): CalendarEvent[] => marked(shown, answers, () => ({}));

const gym = (account: string): CalendarEvent => ({
  key: `gym ${account}`, id: "gym", calendarId: calendarRef(account, account), account, title: "Gym",
  start: at(10), end: at(11), allDay: false, recurring: false,
});

const hourIsFree = (events: CalendarEvent[]): boolean =>
  freeSlots(events, [day], { from: 600, to: 660, minLength: 60, weekends: true }, at(7)).some((d) => d.slots.length > 0);

const warned = (events: CalendarEvent[]): boolean =>
  [A, B].some((account) => findConflicts([...events, gym(account)]).size > 0);

const seen = (events: CalendarEvent[]) => ({
  free: hourIsFree(events),
  warned: warned(events),
  struck: [...new Set(events.map(isDeclined))],
});

const FREE = { free: true, warned: false, struck: [true] };
const BUSY = { free: false, warned: true, struck: [false] };

const inBothOrders = (a: Shown[], b: Shown[], answers: Answers) => [[...a, ...b], [...b, ...a]].map((shown) => seen(copies(shown, answers)));

describe("a meeting in a team calendar one of my accounts created", () => {
  const annas = [primaryOf(A), ownTeam(A)];
  const bens = [primaryOf(B), othersTeam(B)];

  it.each<[string, Answers, typeof FREE]>([
    ["the owner declined", { [A]: "declined" }, FREE],
    ["the other account declined, the owner is not a guest", { [B]: "declined" }, FREE],
    ["both declined", { [A]: "declined", [B]: "declined" }, FREE],
    ["a colleague goes, the owner declined", { [A]: "declined", "kate@example.com": "accepted" }, FREE],
    ["the owner accepted", { [A]: "accepted" }, BUSY],
    ["the owner has not answered", { [A]: "needsAction" }, BUSY],
    ["the owner declined, the other account goes", { [A]: "declined", [B]: "accepted" }, BUSY],
    ["the other account declined, the owner may go", { [A]: "tentative", [B]: "declined" }, BUSY],
    ["only a colleague is a guest", { "kate@example.com": "declined" }, BUSY],
    ["no guests", {}, BUSY],
  ])("%s: the same in either order of the accounts", (_, answers, expected) => {
    expect(inBothOrders(annas, bens, answers)).toEqual([expected, expected]);
  });

  it.each<[string, Answers, typeof FREE]>([
    ["declined", { [A]: "declined" }, FREE],
    ["accepted", { [A]: "accepted" }, BUSY],
    ["not a guest", { "kate@example.com": "accepted" }, BUSY],
  ])("one account, %s", (_, answers, expected) => {
    expect(seen(copies(annas, answers))).toEqual(expected);
  });

  it("invited through a mailing list, so the team calendar does not name me: my answer in the main calendar decides", () => {
    const shown = [primaryOf(A), ownTeam(A), primaryOf(B), othersTeam(B)];
    const list: Attendee = { email: "list@example.com", responseStatus: "needsAction" };
    const main = (account: string, responseStatus: Attendee["responseStatus"]) =>
      teamMeeting(primaryOf(account), {}, { attendees: [list, { email: account, self: true, responseStatus }] });
    const team = [ownTeam(A), othersTeam(B)].map((c) => teamMeeting(c, {}, { attendees: [list] }));
    const merged = (a: Attendee["responseStatus"], b: Attendee["responseStatus"]) => {
      const [annas, bens] = [[main(A, a), team[0]], [main(B, b), team[1]]].map((list) => list.flatMap((e) => e ?? []));
      return [[...annas, ...bens], [...bens, ...annas]].map((events) => seen(oneCopyPerMeeting(events, shown.map(calendar))));
    };
    expect(merged("declined", "declined")).toEqual([FREE, FREE]);
    expect(merged("declined", "accepted")).toEqual([BUSY, BUSY]);
    const [mainA, mainB] = [main(A, "declined"), main(B, "accepted")];
    const events = oneCopyPerMeeting([mainA, team[0], mainB, team[1]].flatMap((e) => e ?? []), shown.map(calendar));
    expect(findConflicts([...events, gym(B)]).size).toBe(0);
  });

  it.each<[string, Attendee, [free: boolean, warned: boolean]]>([
    ["the copy of the team calendar, not marked, still takes the time", { email: "list@example.com" }, [false, true]],
    ["the team calendar declined as a guest: the hour is free", { email: TEAM, self: true, responseStatus: "declined" }, [true, false]],
  ])("accepted and marked free in the main calendar, the other account declined; %s", (_, guest, expected) => {
    const organizer = { email: "boss@example.com" };
    const main = (account: string, responseStatus: Attendee["responseStatus"], over: Partial<RawEvent> = {}) =>
      teamMeeting(primaryOf(account), {}, { attendees: [{ email: account, self: true, responseStatus }], ...over });
    const team = teamMeeting(ownTeam(A), {}, { attendees: [guest], ...(guest.self ? { organizer } : {}) });
    const annas = [main(A, "accepted", { transparency: "transparent" }), team];
    const bens = [main(B, "declined")];
    const shown = [primaryOf(A), ownTeam(A), primaryOf(B)].map(calendar);
    const orders = [[...annas, ...bens], [...bens, ...annas]].map((list) => list.flatMap((e) => e ?? []));
    const results = orders.map((events) => oneCopyPerMeeting(events, shown));
    expect(results.map((events) => [hourIsFree(events), warned(events)])).toEqual([expected, expected]);
  });

  describe("the owner is not a guest, the other account goes", () => {
    const orders = [[...annas, ...bens], [...bens, ...annas]];
    const withCopies = (over: (c: Shown) => Partial<CalendarEvent>) => orders.map((shown) => marked(shown, { [B]: "accepted" }, over));
    const inTeamOf = (account: string, over: Partial<CalendarEvent>) => (c: Shown) =>
      c.account === account && c.googleId === TEAM ? over : {};
    const shownOnce = (events: CalendarEvent[]) => events.filter((e) => e.alsoIn);
    const inMainOfB = (over: Partial<CalendarEvent>) => (c: Shown) => (c.googleId === B ? over : {});

    it("the travel time of the owner counts", () => {
      expect(withCopies(inTeamOf(A, { travelMinutes: 30 })).map((events) => shownOnce(events).map(longestTravel))).toEqual([
        [expect.objectContaining({ account: A, travelMinutes: 30 })],
        [expect.objectContaining({ account: A, travelMinutes: 30 })],
      ]);
    });

    it("the other account marked its copy free: the hour is busy for the owner", () => {
      const results = withCopies(inMainOfB({ free: true }));
      expect(results.map(seen)).toEqual([BUSY, BUSY]);
      expect(results.map((events) => findConflicts([...events, gym(A)]).size)).toEqual([0, 0]);
    });

    it("the owner marked it free, the other account did not: busy for the one that goes", () => {
      const results = withCopies(inTeamOf(A, { free: true, travelMinutes: 30 }));
      expect(results.map(seen)).toEqual([BUSY, BUSY]);
      expect(results.map((events) => shownOnce(events).map(travelOf))).toEqual([[0], [0]]);
    });

    it("both marked it free: the hour is free", () => {
      const results = withCopies(() => ({ free: true }));
      expect(results.map((events) => [hourIsFree(events), warned(events)])).toEqual([[true, false], [true, false]]);
    });

    it("busy in both: the hour is taken by the account that goes", () => {
      const results = withCopies(() => ({}));
      expect(results.map((events) => [A, B].map((account) => findConflicts([...events, gym(account)]).size))).toEqual([[2, 0], [2, 0]]);
    });
  });

  it("the other account declined, a travel time is set in the copy of the owner: the hour is free", () => {
    const travel = (c: Shown) => (c.account === A ? { travelMinutes: 30 } : {});
    const results = [[...annas, ...bens], [...bens, ...annas]].map((shown) => marked(shown, { [B]: "declined" }, travel));
    expect(results.map(seen)).toEqual([FREE, FREE]);
  });

  it("the address of the account is in another letter case in Google", () => {
    const declined = teamMeeting(ownTeam(A), { "Anna@Example.com": "declined" });
    expect(declined && isDeclined(declined)).toBe(true);
    const inApp = teamMeeting(ownTeam("Anna@Example.com"), { [A]: "declined" });
    expect(inApp && isDeclined(inApp)).toBe(true);
  });

  it("accepted: both copies of the account on screen are marked as overlapping", () => {
    const events = copies(annas, { [A]: "accepted" });
    const overlapping = findConflicts([...events, gym(B)]);
    expect([events.length, events.filter((e) => overlapping.has(e.key)).length]).toEqual([2, 2]);
  });

  it("the account the time is taken by is the one that goes", () => {
    const events = copies([...annas, ...bens], { [A]: "declined", [B]: "accepted" });
    expect(findConflicts([...events, gym(B)]).size).toBe(0);
  });
});

describe("a meeting in a team calendar of someone else", () => {
  const annas = [othersTeam(A)];
  const bens = [othersTeam(B)];

  it.each<[string, Answers, typeof FREE]>([
    ["one account declined", { [A]: "declined" }, FREE],
    ["one declined, the other goes", { [A]: "declined", [B]: "accepted" }, BUSY],
    ["none of mine is a guest", { "kate@example.com": "declined" }, BUSY],
  ])("the main calendars are hidden, %s: the guest list of the team calendar tells it", (_, answers, expected) => {
    expect(inBothOrders(annas, bens, answers)).toEqual([expected, expected]);
  });

  it("one main calendar hidden: the answer of its account still counts", () => {
    expect(inBothOrders([primaryOf(A), ...annas], bens, { [A]: "declined", [B]: "accepted" })).toEqual([BUSY, BUSY]);
  });

  it("declined in the main calendar, the account with a hidden main calendar goes: counts for the one that goes", () => {
    const events = copies([primaryOf(A), ...bens], { [A]: "declined", [B]: "accepted" });
    expect([A, B].map((account) => findConflicts([...events, gym(account)]).size)).toEqual([2, 0]);
  });

  it("the team calendar itself was invited and declined: its answer, as in the Going? buttons", () => {
    const over: Partial<RawEvent> = {
      organizer: { email: "boss@example.com" },
      attendees: [{ email: TEAM, self: true, responseStatus: "declined" }, { email: A, responseStatus: "accepted" }],
    };
    const event = teamMeeting(othersTeam(A), {}, over);
    expect(event && isDeclined(event)).toBe(true);
  });
});

describe.each([
  ["of mine", ownTeam(A)],
  ["of someone else", othersTeam(A)],
])("my main calendars are shown next to a team calendar %s", (_, team) => {
  const annas = [primaryOf(A), team];
  const bens = [primaryOf(B), othersTeam(B)];
  const orders = [[...annas, ...bens], [...bens, ...annas]];
  const freeInMain = (c: Shown) => (c.googleId === B ? { free: true } : {});

  it("one account declined, the other goes and marked it free: the hour is free", () => {
    const results = orders.map((shown) => marked(shown, { [A]: "declined", [B]: "accepted" }, freeInMain));
    expect(results.map((events) => [hourIsFree(events), warned(events)])).toEqual([[true, false], [true, false]]);
  });

  it("travel set only in the copy of the team calendar does not count for an account with a copy of its own", () => {
    const travel = (c: Shown) => (c.account === B && c.googleId === TEAM ? { travelMinutes: 60 } : {});
    const results = orders.map((shown) => marked(shown, { [A]: "declined", [B]: "accepted" }, travel));
    expect(results.map((events) => events.filter((e) => e.alsoIn).map(travelOf))).toEqual([[0], [0]]);
  });
});

describe("a meeting in a team calendar of someone else that both accounts marked free", () => {
  it("leaves the hour free", () => {
    const shown = [primaryOf(A), othersTeam(A), primaryOf(B), othersTeam(B)];
    const events = marked(shown, { [A]: "accepted", [B]: "accepted" }, (c) => (c.googleId === TEAM ? {} : { free: true }));
    expect([hourIsFree(events), warned(events)]).toEqual([true, false]);
  });
});

describe("a meeting in my main calendar that I organize", () => {
  it("stays busy whatever the guests answer", () => {
    const organized = teamMeeting(primaryOf(A), { [A]: "accepted", [B]: "declined" }, { organizer: { email: A, self: true } });
    const invited = teamMeeting(primaryOf(B), { [A]: "accepted", [B]: "declined" }, { organizer: { email: A } });
    const both = [organized, invited].flatMap((e) => e ?? []);
    const shown = [primaryOf(A), primaryOf(B)].map(calendar);
    expect([both, [...both].reverse()].map((events) => seen(oneCopyPerMeeting(events, shown)))).toEqual([BUSY, BUSY]);
  });
});

describe("whose time a meeting in a team calendar takes, whose travel and whose free mark count", () => {
  const ACCEPTED = "accepted";
  const DECLINED = "declined";
  const NO_GUEST = null;
  const TRAVEL: Record<string, number> = { [A]: 15, [B]: 30, [TEAM]: 60 };
  const COPY: Record<string, string> = { A, B, T: TEAM };
  const FREE_MARKS = ["", "A", "B", "T", "AB", "AT", "BT", "ABT"];

  const eachAnswer = (mains: string, rows: [goes: string, declined: string, noGuest: string][]) =>
    rows.flatMap((row, a) =>
      row.map((counted, b) => ({ mains, a: [ACCEPTED, DECLINED, NO_GUEST][a], b: [ACCEPTED, DECLINED, NO_GUEST][b], counted })),
    );

  const accountShows = (account: string, letter: string, mains: string, team: Shown): Shown[] =>
    mains.includes(letter) ? [primaryOf(account), team] : [team];

  const minutesInGrid = (events: CalendarEvent[]) => events.filter(takesTime).reduce((max, e) => Math.max(max, travelOf(e)), -1);

  const minutesInWarnings = (events: CalendarEvent[]) => {
    const call = (minutes: number): CalendarEvent => {
      const start = new Date(at(10).getTime() - minutes * 60_000);
      return { ...gym("carol@example.com"), start, end: new Date(start.getTime() + 60_000) };
    };
    return [60, 30, 15, 0].find((minutes) => findConflicts([...events, call(minutes)]).size > 0) ?? -1;
  };

  describe.each([
    {
      whose: "created by account A",
      teamOfA: ownTeam(A),
      table: [
        ...eachAnswer("AB", [["ABT", "AT", "AT"], ["B", "", ""], ["BT", "", "T"]]),
        ...eachAnswer("B", [["BT", "T", "T"], ["B", "", ""], ["BT", "", "T"]]),
        ...eachAnswer("A", [["AT", "AT", "AT"], ["T", "", ""], ["T", "", "T"]]),
        ...eachAnswer("", [["T", "T", "T"], ["T", "", ""], ["T", "", "T"]]),
      ],
    },
    {
      whose: "of someone else",
      teamOfA: othersTeam(A),
      table: [
        ...eachAnswer("AB", [["AB", "A", "A"], ["B", "", ""], ["B", "", "T"]]),
        ...eachAnswer("B", [["BT", "T", "T"], ["B", "", ""], ["B", "", "T"]]),
        ...eachAnswer("A", [["AT", "A", "A"], ["T", "", ""], ["T", "", "T"]]),
        ...eachAnswer("", [["T", "T", "T"], ["T", "", ""], ["T", "", "T"]]),
      ],
    },
  ])("a team calendar $whose", ({ teamOfA, table }) => {
    it.each(table)("main calendars shown: “$mains”, A $a, B $b: the copies that count are “$counted”", ({ mains, a, b, counted }) => {
      const answers: Answers = { ...(a ? { [A]: a } : {}), ...(b ? { [B]: b } : {}) } as Answers;
      const annas = accountShows(A, "A", mains, teamOfA);
      const bens = accountShows(B, "B", mains, othersTeam(B));
      for (const marks of FREE_MARKS) {
        const left = [...counted].filter((copy) => !marks.includes(copy)).map((copy) => TRAVEL[COPY[copy]]);
        const expected = Math.max(-1, ...left);
        const over = ({ googleId }: Shown) => ({
          travelMinutes: TRAVEL[googleId],
          ...([...marks].some((copy) => COPY[copy] === googleId) ? { free: true } : {}),
        });
        for (const shown of [[...annas, ...bens], [...bens, ...annas]]) {
          const events = marked(shown, answers, over);
          expect({ marks, grid: minutesInGrid(events), warnings: minutesInWarnings(events), free: hourIsFree(events) }).toEqual({
            marks, grid: expected, warnings: expected, free: expected < 0,
          });
        }
      }
    });
  });
});
