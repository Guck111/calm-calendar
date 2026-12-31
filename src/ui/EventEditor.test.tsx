// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { allSettled, createWatch, type EventCallable } from "effector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteArmed, deleteRequested, draftChanged, draftOpened, editClicked, editorClosed, eventOpened, loadSeriesFx, rsvpFx, saveFx, slotClicked } from "@/model/editor";
import type { AppError, Calendar, CalendarEvent, EventDraft, EventTime } from "@/shared/api/types";
import { toCalendarEvent } from "@/shared/api/google-events";
import { oneCopyPerMeeting } from "@/shared/api/load";
import { setLang, t } from "@/shared/i18n";
import { followingRecurrence } from "@/shared/api/series/plan";
import { formatFullDate, formatShortDate, formatTime, formatTimeRange, localTimeZone } from "@/shared/lib/date";
import { fromZoned, wallClock } from "@/shared/lib/tz";
import { CALENDARS, ME, MINE, SHARED, TEAM, WORK, WORK_CAL, appScope, calendar, event, invited, renderIn } from "./app-scope.test-utils";
import { EventEditor } from "./EventEditor";
import { isCovered, openLayer } from "./layers";

const mocks = vi.hoisted(() => ({ openExternal: vi.fn(async (_href: string) => {}) }));
vi.mock("@/shared/api/open", () => ({ openExternal: mocks.openExternal }));

beforeEach(() => setLang("en"));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLang("ru");
});

// a zone that is not the test machine's, for the time zone notes
const OTHER_ZONE = localTimeZone() === "Asia/Tokyo" ? "America/New_York" : "Asia/Tokyo";

type Setup = {
  // oxlint-disable-next-line typescript/no-explicit-any -- every event has a payload of its own
  open: [EventCallable<any>, unknown];
  accounts?: string[];
  calendars?: Calendar[];
  events?: CalendarEvent[];
  series?: string[];
  /** when the series starts */
  seriesStart?: EventTime;
  seriesFails?: boolean;
  /** the rule of the series comes after it */
  seriesLater?: Promise<void>;
  saving?: Promise<void>;
};

const show = async ({ open, accounts, calendars, events, series = [], seriesStart, seriesFails, seriesLater, saving }: Setup) => {
  const saves = vi.fn(async (_p: { draft: EventDraft; scope: string }) => saving);
  const answers = vi.fn(async (_p: { event: CalendarEvent; status: string }) => {});
  const series$ = async () => {
    await seriesLater;
    if (seriesFails) throw { kind: "other", message: "no series" };
    return { recurrence: series, start: seriesStart ?? null };
  };
  const scope = await appScope({ accounts, calendars, events, handlers: [[saveFx, saves], [rsvpFx, answers], [loadSeriesFx, series$]] });
  const deletes = vi.fn();
  createWatch({ unit: deleteRequested, scope, fn: deletes });
  const opening = allSettled(open[0], { scope, params: open[1] });
  // it would wait for the rule too
  if (!seriesLater) await opening;
  renderIn(scope, <EventEditor />);
  return { scope, saves, answers, deletes };
};

const opened = (over: Partial<CalendarEvent> = {}, rest: Omit<Setup, "open"> = {}) =>
  show({ open: [eventOpened, event(over)], ...rest });

const created = (rest: Omit<Setup, "open"> = {}) =>
  show({ open: [slotClicked, { start: new Date(2026, 10, 11, 9, 0) }], ...rest });

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole("button", { name })).toBeNull();
const dialog = () => screen.queryByRole("dialog");
const input = (name: string) => screen.getByRole("textbox", { name }) as HTMLInputElement;
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const key = (k: string) => act(() => void fireEvent.keyDown(window, { key: k }));

describe("event card", () => {
  it("shows the title, the time, the calendar and closes with the cross", async () => {
    await opened();
    const card = dialog() as HTMLElement;
    expect(card.getAttribute("aria-label")).toBe("Event");
    expect(screen.getByRole("heading").textContent).toBe("Dentist");
    expect(within(card).getByText(`${formatFullDate(event().start)}, ${formatTimeRange(event().start, event().end)}`)).toBeTruthy();
    expect(within(card).getByText("Personal")).toBeTruthy();
    // one account: no account name next to the calendar
    expect(within(card).queryByText(ME)).toBeNull();
    fireEvent.click(button("Close"));
    expect(dialog()).toBeNull();
  });

  it("with several accounts the card names the account of the calendar", async () => {
    await opened({}, { accounts: [ME, WORK] });
    expect(screen.getByText(ME)).toBeTruthy();
  });

  it("an event over midnight shows both dates", async () => {
    const start = new Date(2026, 10, 11, 23, 0);
    const end = new Date(2026, 10, 12, 1, 0);
    await opened({ start, end });
    expect(screen.getByText(`${formatFullDate(start)}, ${formatTime(start)} — ${formatFullDate(end)}, ${formatTime(end)}`)).toBeTruthy();
  });

  it("an all-day event shows its day, a longer one its first and last day", async () => {
    await opened({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12) });
    expect(screen.getByText(`${formatFullDate(new Date(2026, 10, 11))}, all day`)).toBeTruthy();
    cleanup();
    await opened({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 14) });
    expect(screen.getByText(`${formatFullDate(new Date(2026, 10, 11))} — ${formatFullDate(new Date(2026, 10, 13))}`)).toBeTruthy();
  });

  it("the place opens in Google Maps, a link opens as it is", async () => {
    await opened({ location: "Gdynia, Świętojańska 1" });
    fireEvent.click(button("Gdynia, Świętojańska 1"));
    expect(mocks.openExternal).toHaveBeenCalledWith(
      "https://www.google.com/maps/search/?api=1&query=Gdynia%2C%20%C5%9Awi%C4%99toja%C5%84ska%201",
    );
    expect(button("Gdynia, Świętojańska 1").title).toBe("Open in Google Maps");
  });

  it("a place of spaces only is no link to the map", async () => {
    await opened({ location: "  " });
    expect(screen.queryByTitle(t.editor.openMap)).toBeNull();
  });

  it("Join opens the video meeting, Open in Google the event page", async () => {
    await opened({
      meeting: { provider: "Google Meet", url: "https://meet.google.com/abc" } as CalendarEvent["meeting"],
      htmlLink: "https://calendar.google.com/event?eid=1",
    });
    const join = button(/Join/);
    expect(join.title).toBe("Join with Google Meet");
    fireEvent.click(join);
    expect(mocks.openExternal).toHaveBeenLastCalledWith("https://meet.google.com/abc");
    fireEvent.click(button(/In Google/));
    expect(mocks.openExternal).toHaveBeenLastCalledWith(`https://calendar.google.com/event?eid=1&authuser=${encodeURIComponent(ME)}`);
  });

  it("In Google opens the event page in the account of the event, not in the first signed-in one", async () => {
    const htmlLink = "https://www.google.com/calendar/event?eid=d29yaw";
    await opened({ calendarId: WORK_CAL, account: WORK, htmlLink }, { accounts: [ME, WORK] });
    fireEvent.click(button(/In Google/));
    expect(mocks.openExternal).toHaveBeenCalledWith(`${htmlLink}&authuser=${encodeURIComponent(WORK)}`);
  });

  it("no link to Google for an event without one", async () => {
    await opened();
    noButton(/In Google/);
  });

  it("guests with their answers, attachments, description as plain text and travel time", async () => {
    await opened({
      attendees: [
        { email: ME, self: true, organizer: true, responseStatus: "accepted" },
        { email: "anna@example.com", displayName: "Anna", responseStatus: "declined" },
        { email: "bob@example.com", responseStatus: "tentative" },
      ],
      attachments: [{ fileUrl: "https://drive.google.com/file/d/1/view", title: "Plan.pdf" }],
      description: "<b>Bring</b> the X-ray",
      travelMinutes: 30,
    });
    const card = dialog() as HTMLElement;
    expect(within(within(card).getByRole("list", { name: "Guests" })).getAllByRole("listitem")).toHaveLength(3);
    expect(within(card).getByText("organizer")).toBeTruthy();
    expect(within(card).getByText("Anna").getAttribute("title")).toBe("anna@example.com");
    expect(within(card).getByText("not going")).toBeTruthy();
    expect(within(card).getByText("maybe")).toBeTruthy();
    expect(within(card).getByText("Bring the X-ray")).toBeTruthy();
    expect(within(card).getByText("Travel time")).toBeTruthy();
    fireEvent.click(button(/Plan\.pdf/));
    expect(mocks.openExternal).toHaveBeenCalledWith(`https://drive.google.com/file/d/1/view?authuser=${encodeURIComponent(ME)}`);
  });

  it("an attachment opens in the account of the event, not in the first signed-in one", async () => {
    const attachments = [{ fileUrl: "https://docs.google.com/document/d/d1/edit", title: "Agenda" }];
    await opened({ calendarId: WORK_CAL, account: WORK, attachments }, { accounts: [ME, WORK] });
    fireEvent.click(button(/Agenda/));
    expect(mocks.openExternal).toHaveBeenCalledWith(`https://docs.google.com/document/d/d1/edit?authuser=${encodeURIComponent(WORK)}`);
  });

  it("an event marked to remind in Do not disturb says so", async () => {
    await opened({ remindInQuiet: true });
    expect(within(dialog() as HTMLElement).getByText("Remind even in Do not disturb")).toBeTruthy();
  });

  it("an unmarked or all-day event says nothing about Do not disturb", async () => {
    await opened({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), remindInQuiet: true });
    expect(screen.queryByText("Remind even in Do not disturb")).toBeNull();
  });

  it("an all-day event shows no travel time", async () => {
    await opened({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), travelMinutes: 30 });
    expect(screen.queryByText("Travel time")).toBeNull();
  });

  it("the same meeting in another account is named, an overlap with another account is warned about", async () => {
    const call = event({ key: "k2", id: "e2", calendarId: WORK_CAL, account: WORK, title: "Call" });
    const alsoIn = [{ calendarId: WORK_CAL, id: "w1" }];
    await opened({ alsoIn }, { accounts: [ME, WORK], events: [event({ alsoIn }), call] });
    expect(screen.getByText(`Also in: ${WORK}`)).toBeTruthy();
    cleanup();
    await opened({}, { accounts: [ME, WORK], events: [event(), call] });
    expect(screen.getByText(/^Overlaps with: Call/)).toBeTruthy();
  });

  describe("a meeting two of my accounts are invited to", () => {
    const inWork = (attendance: "declined" | "possible") => ({ alsoIn: [{ calendarId: WORK_CAL, id: "w1", own: true as const, attendance }] });
    const line = `Not declined in: ${WORK}`;

    it("declined here, not in the other account: the card names that account", async () => {
      await opened({ ...invited("declined"), ...inWork("possible") }, { accounts: [ME, WORK] });
      expect(screen.getByText(line)).toBeTruthy();
    });

    it.each([
      ["only in the other account", undefined, 30, `30 min${WORK}`],
      ["longer in the other account", 15, 30, `30 min${WORK}`],
      ["longer here", 45, 30, "45 min"],
      ["the same in both", 30, 30, "30 min"],
      ["only here", 30, undefined, "30 min"],
    ])("travel set %s: the card names the account it comes from unless it is this one", async (_, here, there, shown) => {
      await opened({ travelMinutes: here, alsoIn: [{ ...inWork("possible").alsoIn[0], travelMinutes: there }] }, { accounts: [ME, WORK] });
      expect(screen.getByText("Travel time").nextElementSibling?.textContent).toBe(shown);
    });

    it.each([
      ["declined in both", invited("declined"), inWork("declined")],
      ["accepted here", invited("accepted"), inWork("possible")],
      ["declined, no other account", invited("declined"), {}],
    ])("%s: no such line", async (_, answer, others) => {
      await opened({ ...answer, ...others }, { accounts: [ME, WORK] });
      expect(screen.queryByText(/Not declined/)).toBeNull();
    });

    describe("the card shows a colleague's copy", () => {
      const anotherColleagues = { calendarId: "third@example.com\u0000kate", id: "t1" };
      const colleagues = (attendance: "declined" | "possible", answer: Partial<CalendarEvent>) =>
        opened({ ...answer, alsoIn: [...inWork(attendance).alsoIn, anotherColleagues], ownCopyHidden: true }, { accounts: [ME, WORK] });

      it.each([
        ["going", invited("accepted")],
        ["the organizer", {}],
      ])("declined in my account, the colleague is %s: the card names my account", async (_, answer) => {
        await colleagues("declined", answer);
        expect(screen.getByText("Declined").nextElementSibling?.textContent).toBe(WORK);
      });

      it.each([
        ["I have not declined", "possible", invited("accepted")],
        ["the card already says No", "declined", invited("declined")],
      ] as const)("%s: no such line", async (_, attendance, answer) => {
        await colleagues(attendance, answer);
        expect(screen.queryByText("Declined")).toBeNull();
      });
    });

    describe("the card shows the copy of a team calendar that organizes the meeting", () => {
      const TEAM_CAL = `${ME}\u0000c_1f2e3d@group.calendar.google.com`;
      const inTeam = (responseStatus: "declined" | "accepted", others: Partial<CalendarEvent>) =>
        opened(
          { calendarId: TEAM_CAL, attendees: [{ email: ME, responseStatus }], ...others },
          { accounts: [ME, WORK], calendars: [...CALENDARS, calendar(TEAM_CAL)] },
        );

      it.each<[string, Partial<CalendarEvent>, string]>([
        ["declined here", {}, ME],
        ["declined in both", inWork("declined"), `${ME}, ${WORK}`],
      ])("%s: the card names who declined", async (_, others, names) => {
        await inTeam("declined", others);
        expect(screen.getByText("Declined").nextElementSibling?.textContent).toBe(names);
        expect(screen.queryByText(/Not declined/)).toBeNull();
      });

      it("declined here, not in the other account: the card names that account", async () => {
        await inTeam("declined", inWork("possible"));
        expect(screen.getByText(line)).toBeTruthy();
        expect(screen.queryByText("Declined")).toBeNull();
      });

      describe("next to the copy of the main calendar", () => {
        const LIST = { email: "list@example.com" };
        const names = (email: string, responseStatus: "declined" | "accepted") => ({ email, responseStatus });
        const beside = async (
          inGuests: CalendarEvent["attendees"],
          mine: "declined" | "accepted",
          theirs: "declined" | "accepted",
        ) => {
          const meeting = { iCalUID: "m@google.com", attendees: inGuests };
          const invitedAs = (account: string, calendarId: string, answer: "declined" | "accepted") =>
            event({
              ...meeting, key: calendarId, account, calendarId, organizerSelf: false,
              attendees: [{ ...names(account, answer), self: true }],
            });
          const calendars = [
            calendar(`${ME}\u0000${ME}`, { owned: true }),
            calendar(TEAM_CAL, { owned: true }),
            calendar(`${WORK}\u0000${WORK}`, { owned: true }),
          ];
          const shown = oneCopyPerMeeting(
            [
              invitedAs(ME, calendars[0].id, mine),
              event({ ...meeting, key: "team", calendarId: TEAM_CAL }),
              invitedAs(WORK, calendars[2].id, theirs),
            ],
            calendars,
          );
          await opened(shown.find((e) => e.key === "team"), { accounts: [ME, WORK], calendars });
        };

        it("invited through a mailing list and declined: the card names my account", async () => {
          await beside([LIST], "declined", "declined");
          expect(screen.getByText("Declined").nextElementSibling?.textContent).toBe(`${ME}, ${WORK}`);
        });

        it("both accounts declined: each is named once", async () => {
          await beside([names(ME, "declined"), names(WORK, "declined")], "declined", "declined");
          expect(screen.getByText("Declined").nextElementSibling?.textContent).toBe(`${ME}, ${WORK}`);
        });

        it.each([
          ["by name", [names(ME, "declined"), names(WORK, "accepted")]],
          ["through a mailing list", [LIST]],
        ])("invited %s, declined here, the other account goes: the card names the other one", async (_, guests) => {
          await beside(guests, "declined", "accepted");
          expect(screen.getByText(line)).toBeTruthy();
          expect(screen.queryByText("Declined")).toBeNull();
        });

        it.each([
          ["by name", [names(ME, "accepted"), names(WORK, "declined")]],
          ["through a mailing list", [LIST]],
        ])("invited %s, going here, the other account declined: neither line", async (_, guests) => {
          await beside(guests, "accepted", "declined");
          expect(screen.queryByText(/[Dd]eclined/)).toBeNull();
        });
      });

      it("accepted here: neither line", async () => {
        await inTeam("accepted", inWork("declined"));
        expect(screen.queryByText(/[Dd]eclined/)).toBeNull();
      });
    });

    it("No on the same calendar open to both accounts: the card does not call the account not declined", async () => {
      const [here, there] = [ME, WORK].map((account) => `${account}\u0000${WORK}`);
      const alsoIn = [{ calendarId: there, id: "e1", own: true as const, attendance: "possible" as const }];
      await opened(
        { ...invited("accepted"), calendarId: here, alsoIn, ownCopyHidden: true },
        { accounts: [ME, WORK], calendars: [calendar(here), calendar(there)] },
      );
      fireEvent.click(button("No"));
      await waitFor(() => expect(button("No").getAttribute("aria-pressed")).toBe("true"));
      expect(screen.queryByText(/Not declined/)).toBeNull();
    });

    it("an account with two copies of the meeting is named once", async () => {
      const copies = ["primary", "team"].map((id) => ({ calendarId: `${WORK}\u0000${id}`, id, own: true as const, attendance: "possible" as const }));
      const calendars = [...CALENDARS, calendar(`${WORK}\u0000team`)];
      await opened({ ...invited("declined"), alsoIn: copies }, { accounts: [ME, WORK], calendars });
      expect(screen.getByText(`Also in: ${WORK}`)).toBeTruthy();
      expect(screen.getByText(line)).toBeTruthy();
    });
  });

  it("an event in another time zone shows its own clock and zone", async () => {
    await opened({ timeZone: OTHER_ZONE });
    expect(screen.getByText(new RegExp(OTHER_ZONE.split("/")[1].replace("_", " ")))).toBeTruthy();
  });

  it("in the system time zone there is no zone note", async () => {
    await opened({ timeZone: localTimeZone() });
    expect(screen.queryByText(/GMT/)).toBeNull();
  });

  it("a read-only calendar: a note, no Edit and Delete, Duplicate still there", async () => {
    await opened({ calendarId: SHARED });
    expect(screen.getByText("Read-only calendar.")).toBeTruthy();
    noButton("Edit");
    noButton("Delete");
    expect(button("Duplicate")).toBeTruthy();
  });

  it("a holiday is only read: nothing to open, copy, change or delete", async () => {
    const HOLIDAYS = `${ME}\u0000holidays`;
    await opened(
      { calendarId: HOLIDAYS, htmlLink: "https://calendar.google.com/event?eid=2" },
      { calendars: [...CALENDARS, calendar(HOLIDAYS, { name: "Holidays", accessRole: "reader", holiday: true })] },
    );
    expect(screen.getByText("Holidays")).toBeTruthy();
    noButton(/In Google/);
    noButton("Duplicate");
    noButton("Edit");
    noButton("Delete");
  });

  it("the card is lit by the event's color, an own color over the calendar's", async () => {
    await opened({ colorId: "11" });
    expect(dialog()?.hasAttribute("data-event-card")).toBe(true);
    expect(dialog()?.style.getPropertyValue("--c")).toBe("#d50000");
  });

  it("without writable calendars there is nothing to copy into", async () => {
    await opened({ calendarId: SHARED }, { calendars: [calendar(SHARED, { accessRole: "reader" })] });
    noButton("Duplicate");
  });

  it("Duplicate opens the form of a new event with the same title", async () => {
    await opened();
    fireEvent.click(button("Duplicate"));
    expect(dialog()?.getAttribute("aria-label")).toBe("New event");
    expect((screen.getByPlaceholderText("Title") as HTMLInputElement).value).toBe("Dentist");
  });

  it("Delete of a one-off event deletes it at once", async () => {
    const { deletes } = await opened();
    fireEvent.click(button("Delete"));
    await waitFor(() => expect(deletes).toHaveBeenCalledWith(expect.objectContaining({ scope: "this" })));
  });

  it("Delete of a series occurrence asks which events, Cancel and Esc take the question back", async () => {
    const { deletes } = await opened({ recurring: true, recurringEventId: "master" });
    fireEvent.click(button("Delete"));
    const ask = screen.getByRole("group", { name: "Delete recurring event" });
    expect(within(ask).getByRole("button", { name: "This event" })).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Delete recurring event" })).toBeNull();

    fireEvent.click(button("Delete"));
    key("Escape");
    expect(screen.queryByRole("group", { name: "Delete recurring event" })).toBeNull();
    expect(dialog()).not.toBeNull();

    fireEvent.click(button("Delete"));
    fireEvent.click(button("This and following events"));
    await waitFor(() => expect(deletes).toHaveBeenCalledWith(expect.objectContaining({ scope: "following" })));
  });

  it("This event deletes only the occurrence of a series", async () => {
    const { deletes } = await opened({ recurring: true, recurringEventId: "master" });
    fireEvent.click(button("Delete"));
    fireEvent.click(button("This event"));
    await waitFor(() => expect(deletes).toHaveBeenCalledWith(expect.objectContaining({ scope: "this" })));
  });

  it("a series occurrence describes its repeat once the rule has loaded", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    await waitFor(() => expect(screen.getByText(/day/i)).toBeTruthy());
    expect(screen.queryByText("Recurring event.")).toBeNull();
  });

  it("the rule of another series, or no series at all, is not described on the card", async () => {
    const { scope } = await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    await act(() => allSettled(loadSeriesFx, { scope, params: { calendarId: WORK_CAL, id: "master", day: { id: "master_1", calendarId: WORK_CAL } } }));
    expect(screen.getByText("Recurring event.")).toBeTruthy();
    cleanup();
    await opened({ recurring: true });
    expect(screen.getByText("Recurring event.")).toBeTruthy();
  });

  it("while the series rule is unknown the card says just recurring", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { seriesFails: true });
    expect(screen.getByText("Recurring event.")).toBeTruthy();
  });

  it("an invitation: the current answer is pressed, another one is sent, the same one is not", async () => {
    const { answers } = await opened({
      organizerSelf: false,
      attendees: [{ email: ME, self: true, responseStatus: "tentative" }],
    });
    const rsvp = screen.getByRole("group", { name: "Going?" });
    const maybe = within(rsvp).getByRole("button", { name: "Maybe" });
    expect(maybe.getAttribute("aria-pressed")).toBe("true");
    expect(within(rsvp).getByRole("button", { name: "Yes" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(maybe);
    expect(answers).not.toHaveBeenCalled();
    fireEvent.click(within(rsvp).getByRole("button", { name: "No" }));
    await waitFor(() => expect(answers).toHaveBeenCalledWith(expect.objectContaining({ status: "declined" })));
  });

  it("my own event has no Going? question", async () => {
    await opened({ attendees: [{ email: ME, self: true, organizer: true }] });
    expect(screen.queryByRole("group", { name: "Going?" })).toBeNull();
  });

  it("Edit opens the form, Esc there returns to the card, Esc on the card closes it", async () => {
    await opened();
    fireEvent.click(button("Edit"));
    expect(screen.getByPlaceholderText("Title")).toBeTruthy();
    key("Escape");
    expect(screen.getByRole("heading").textContent).toBe("Dentist");
    key("Escape");
    expect(dialog()).toBeNull();
  });

  it("other keys leave the card open", async () => {
    await opened();
    key("Enter");
    expect(dialog()).not.toBeNull();
  });

  it("a click on the backdrop closes the card, a click inside does not", async () => {
    await opened();
    const card = dialog() as HTMLElement;
    fireEvent.mouseDown(card);
    expect(dialog()).not.toBeNull();
    fireEvent.mouseDown(card.parentElement as HTMLElement);
    expect(dialog()).toBeNull();
  });
});

describe("event form", () => {
  it("a new event: Save sends the draft, there is no Delete and Cancel", async () => {
    const { saves } = await created();
    expect(dialog()?.getAttribute("aria-label")).toBe("New event");
    noButton("Delete");
    noButton("Cancel");
    expect(button("Save").className).toContain("accentGlass");
    type(screen.getByPlaceholderText("Title"), "Gym");
    type(input("Location"), "Club");
    type(screen.getByPlaceholderText("Agenda, links, notes"), "Bring shoes");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalledTimes(1));
    expect(saves.mock.calls[0][0]).toMatchObject({
      scope: "this",
      draft: { title: "Gym", location: "Club", description: "Bring shoes", calendarId: MINE, startTime: "09:00" },
    });
  });

  it("the end before the start is an error, nothing is saved", async () => {
    const { saves } = await created();
    type(screen.getByLabelText("End time"), "08:00");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/end/i));
    expect(saves).not.toHaveBeenCalled();
  });

  it("moving the start moves the end; dates change too", async () => {
    await created();
    type(screen.getByLabelText("Start time"), "10:00");
    expect((screen.getByLabelText("End time") as HTMLInputElement).value).toBe("11:00 AM");
    type(screen.getByLabelText("Start date"), "11/12/2026");
    fireEvent.blur(screen.getByLabelText("Start date"));
    expect((screen.getByLabelText("End date") as HTMLInputElement).value).toBe("11/12/2026");
    type(screen.getByLabelText("End date"), "2026-11-13");
    fireEvent.blur(screen.getByLabelText("End date"));
    expect((screen.getByLabelText("End date") as HTMLInputElement).value).toBe("11/13/2026");
    type(screen.getByLabelText("End time"), "12:00");
    expect((screen.getByLabelText("End time") as HTMLInputElement).value).toBe("12:00");
  });

  it("All day hides the times and the time zone, travel time", async () => {
    await created();
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(screen.queryByLabelText("End time")).toBeNull();
    expect(button(/More/).textContent).not.toMatch(/Time zone/);
    expect(screen.queryByRole("checkbox", { name: "Remind even in Do not disturb" })).toBeNull();
    fireEvent.click(button(/More/));
    expect(screen.queryByText("Travel time")).toBeNull();
  });

  const reminderRows = () => screen.getAllByRole("combobox", { name: "Reminder" }) as HTMLSelectElement[];
  const reminderTexts = () => reminderRows().map((row) => row.selectedOptions[0].textContent);

  it("reminders: the event's own are listed and a changed list is saved, email ones stay with it", async () => {
    const { saves } = await opened({ reminders: [30, 1440], emailReminders: [60] });
    fireEvent.click(button("Edit"));
    expect(reminderTexts()).toEqual(["30 minutes before", "1 day before"]);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove the reminder" })[0]);
    fireEvent.click(button("Add a reminder"));
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalledTimes(1));
    expect(saves.mock.calls[0][0].draft).toMatchObject({ reminders: [1440, 10], emailReminders: [60] });
  });

  it("reminders: a new event names the calendar's; all day offers a day and a time instead", async () => {
    const personal = calendar(MINE, { name: "Personal", defaultReminders: [10] });
    const { saves } = await created({ calendars: [personal, ...CALENDARS.slice(1)] });
    expect(reminderTexts()).toEqual(["As in the calendar (10 minutes before)"]);
    fireEvent.change(reminderRows()[0], { target: { value: "30" } });
    expect(reminderTexts()).toEqual(["30 minutes before"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect(reminderTexts()).toEqual(["As in the calendar"]);
    fireEvent.change(reminderRows()[0], { target: { value: "900" } });
    expect(reminderTexts()[0]).toMatch(/^1 day before, at 0?9:00/);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalledTimes(1));
    expect(saves.mock.calls[0][0].draft).toMatchObject({ allDay: true, reminders: [900] });
  });

  it("reminders: an all-day event reminded on the day itself is saved after another change", async () => {
    const { saves } = await opened({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), reminders: [0] });
    fireEvent.click(button("Edit"));
    type(screen.getByPlaceholderText("Title"), "Birthday");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalledTimes(1));
    expect(saves.mock.calls[0][0].draft).toMatchObject({ title: "Birthday", reminders: [0] });
  });

  const unseenNote = () => screen.queryByText("Reminders on the day itself, set on the Google website, are not shown here");

  it("reminders: a saved all-day event with no reminder from Google warns that those on the day itself are not shown", async () => {
    await opened({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), reminders: [] });
    fireEvent.click(button("Edit"));
    expect(unseenNote()).toBeTruthy();
  });

  it("reminders: a new all-day event left with no reminder does not warn", async () => {
    await created();
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    fireEvent.change(reminderRows()[0], { target: { value: "none" } });
    expect(reminderTexts()).toEqual(["No reminder"]);
    expect(screen.queryByLabelText("Start time")).toBeNull();
    expect(unseenNote()).toBeNull();
  });

  it("reminders: with five email ones there is no room for another", async () => {
    await opened({ reminders: [], emailReminders: [10, 30, 60, 120, 1440] });
    fireEvent.click(button("Edit"));
    expect([...reminderRows()[0].options].map((o) => o.textContent)).toEqual(["As in the calendar", "No reminder"]);
  });

  it("reminders: switching all day on warns that the email ones set in Google will go", async () => {
    const warning = "Email reminders set in Google will be removed";
    await opened({ reminders: [30], emailReminders: [60] });
    fireEvent.click(button("Edit"));
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect(reminderTexts()).toEqual(["As in the calendar"]);
    expect(screen.getByText(warning)).toBeTruthy();
  });

  it("reminders: email ones count towards Google's five", async () => {
    await opened({ reminders: [0, 5, 10], emailReminders: [60, 1440] });
    fireEvent.click(button("Edit"));
    expect(reminderRows()).toHaveLength(3);
    noButton("Add a reminder");
  });

  it("calendars of several accounts are grouped by account", async () => {
    const { saves } = await created({ accounts: [ME, WORK] });
    const select = screen.getAllByRole("combobox")[1] as HTMLSelectElement;
    expect([...select.querySelectorAll("optgroup")].map((g) => g.label)).toEqual([ME, WORK]);
    fireEvent.change(select, { target: { value: WORK_CAL } });
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves.mock.calls[0][0].draft.calendarId).toBe(WORK_CAL));
  });

  it("one account: plain list of its writable calendars", async () => {
    await created({ calendars: [calendar(MINE, { name: "Personal" }), calendar(TEAM, { name: "Team" })] });
    const select = screen.getAllByRole("combobox")[1] as HTMLSelectElement;
    expect(select.querySelector("optgroup")).toBeNull();
    expect([...select.options].map((o) => o.text)).toEqual(["Personal", "Team"]);
  });

  it("an existing event moves only between calendars of its account", async () => {
    await opened({}, { accounts: [ME, WORK] });
    fireEvent.click(button("Edit"));
    const select = screen.getAllByRole("combobox")[1] as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(["Personal", "Team"]);
  });

  it("a series occurrence can't change calendar: it is shown as text", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    fireEvent.click(button("Edit"));
    const field = screen.getByText("Calendar").parentElement as HTMLElement;
    expect(within(field).queryByRole("combobox")).toBeNull();
    expect(field.textContent).toContain("Personal");
  });

  describe("in a calendar the app no longer lists", () => {
    const gone = "gone@example.com\u0000old";
    const edit = async (over: Partial<CalendarEvent>) => {
      const { scope } = await opened({ calendarId: gone, ...over }, { series: ["RRULE:FREQ=DAILY"] });
      await act(() => allSettled(editClicked, { scope }));
    };

    it("the form of a series occurrence names the calendar by its id", async () => {
      await edit({ recurring: true, recurringEventId: "master" });
      expect((screen.getByText("Calendar").parentElement as HTMLElement).textContent).toContain(gone);
    });

    it("the form of a single event opens, with no reminders of the calendar to name", async () => {
      await edit({});
      expect(screen.getByPlaceholderText("Title")).toBeTruthy();
      expect(reminderTexts()).toEqual(["As in the calendar"]);
    });
  });

  it("an existing event: Cancel returns the card, Delete is there", async () => {
    await opened();
    fireEvent.click(button("Edit"));
    type(screen.getByPlaceholderText("Title"), "Changed");
    fireEvent.click(button("Cancel"));
    expect(screen.getByRole("heading").textContent).toBe("Dentist");
    fireEvent.click(button("Edit"));
    expect((screen.getByPlaceholderText("Title") as HTMLInputElement).value).toBe("Dentist");
    expect(button("Delete")).toBeTruthy();
  });

  it("saving a series occurrence asks which events; with a changed rule only this and following", async () => {
    const { saves } = await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    fireEvent.click(button("Edit"));
    fireEvent.click(button("Save"));
    const ask = screen.getByRole("group", { name: "Save recurring event" });
    expect(within(ask).getByRole("button", { name: "This event" })).toBeTruthy();
    expect(within(ask).queryByText(/repeat has changed/)).toBeNull();
    fireEvent.click(within(ask).getByRole("button", { name: "This event" }));
    await waitFor(() => expect(saves).toHaveBeenCalledWith(expect.objectContaining({ scope: "this" })));
  });

  it("This and following events saves the rest of the series", async () => {
    const { saves } = await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    fireEvent.click(button("Edit"));
    fireEvent.click(button("Save"));
    fireEvent.click(button("This and following events"));
    await waitFor(() => expect(saves).toHaveBeenCalledWith(expect.objectContaining({ scope: "following" })));
  });

  describe("a save of the series that failed", () => {
    const scrolled = vi.fn();
    beforeEach(() => {
      Element.prototype.scrollIntoView = function (this: Element, where) {
        scrolled(this.textContent?.startsWith("Repeat"), where);
      };
    });
    afterEach(() => void Reflect.deleteProperty(Element.prototype, "scrollIntoView"));

    const repeat = () => screen.getByRole("combobox", { name: "Repeat" });
    /** "This and following events" chosen, the answer is on its way; `fail` brings it */
    const saved = async (mark: Partial<AppError>, rest: Partial<Setup> = {}) => {
      let refuse!: (e: AppError) => void;
      const saving = new Promise<void>((_, reject) => (refuse = reject));
      const { scope } = await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"], saving, ...rest });
      fireEvent.click(button("Edit"));
      fireEvent.click(button("Save"));
      fireEvent.click(button("This and following events"));
      const failLate = () => act(async () => refuse({ kind: "other", message: "Not saved", ...mark }));
      const fail = async () => {
        await failLate();
        expect(screen.getByRole("alert").textContent).toBe("Not saved");
      };
      return { fail, failLate, scope };
    };

    it("asking for another repeat, brings the repeat field into view and gives it the focus", async () => {
      const { fail } = await saved({ field: "repeat" });
      await fail();
      expect(document.activeElement).toBe(repeat());
      expect(scrolled.mock.calls).toEqual([[true, { block: "nearest" }]]);
    });

    it("for another reason, leaves the form where it is", async () => {
      const { fail } = await saved({});
      await fail();
      expect(document.activeElement).not.toBe(repeat());
      expect(scrolled).not.toHaveBeenCalled();
    });

    it("after its form was closed, leaves the form of another event where it is", async () => {
      const { failLate, scope } = await saved({ field: "repeat" });
      // not awaited: it would wait for the save too
      await act(async () => void allSettled(slotClicked, { scope, params: { start: new Date(2026, 10, 11, 9, 0) } }));
      const calendars = screen.getByRole("combobox", { name: "Calendar" });
      calendars.focus();
      await failLate();
      expect(document.activeElement).toBe(calendars);
      expect(scrolled).not.toHaveBeenCalled();
    });

    it("does not take the focus from a field being typed in: the next letter would choose a repeat", async () => {
      const { fail } = await saved({ field: "repeat" });
      const title = screen.getByPlaceholderText("Title");
      title.focus();
      await fail();
      expect(document.activeElement).toBe(title);
      expect(scrolled.mock.calls).toEqual([[true, { block: "nearest" }]]);
    });

    it("does not take the focus from a window opened over the form", async () => {
      const { fail } = await saved({ field: "repeat" });
      const over = document.body.appendChild(document.createElement("div"));
      const inside = over.appendChild(document.createElement("button"));
      const close = openLayer(over, () => {});
      inside.focus();
      await fail();
      expect(document.activeElement).toBe(inside);
      close();
      over.remove();
    });

    it("does not take the focus under the sign-in card, which makes the form inert", async () => {
      const { fail } = await saved({ field: "repeat" });
      (dialog() as HTMLElement).setAttribute("inert", "");
      await fail();
      expect(document.activeElement).not.toBe(screen.getByRole("combobox", { name: "Repeat", hidden: true }));
    });

    it("while the draft had no date, and so the form no repeat field, does not lose the next request", async () => {
      const { fail, scope } = await saved({ field: "repeat" });
      // the date field itself never empties the draft
      // not awaited: it would wait for the save too
      const dated = (startDate: string) => act(() => void allSettled(draftChanged, { scope, params: { startDate } }));
      dated("");
      expect(screen.queryByRole("combobox", { name: "Repeat" })).toBeNull();
      await fail();
      dated("2026-11-11");
      fireEvent.click(button("Save"));
      await act(async () => void fireEvent.click(button("This and following events")));
      expect(document.activeElement).toBe(repeat());
    });

    it("gives the focus to the repeat field once the rule of the series is loaded", async () => {
      let load!: () => void;
      const { fail } = await saved({ field: "repeat" }, { seriesLater: new Promise<void>((done) => (load = done)) });
      await fail();
      expect(document.activeElement).not.toBe(repeat());
      await act(async () => load());
      expect(document.activeElement).toBe(repeat());
    });
  });

  it("a changed repeat rule leaves only this and following", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    fireEvent.click(button("Edit"));
    const repeat = screen.getAllByRole("combobox", { name: "Repeat" })[0];
    const weekly = [...(repeat as HTMLSelectElement).options].find((o) => o.value !== "none" && o.value !== (repeat as HTMLSelectElement).value);
    fireEvent.change(repeat, { target: { value: weekly?.value } });
    fireEvent.click(button("Save"));
    const ask = screen.getByRole("group", { name: "Save recurring event" });
    expect(within(ask).getByText(/repeat has changed/)).toBeTruthy();
    expect(within(ask).queryByRole("button", { name: "This event" })).toBeNull();
    expect(within(ask).getByRole("button", { name: "This and following events" })).toBeTruthy();
  });

  describe("an occurrence of a meeting that is also in another account", () => {
    const NOTE = "This meeting is also in another of your accounts, so all its events can be changed together only from the first one.";
    const alsoIn = [{ calendarId: WORK_CAL, id: "w1", recurringEventId: "w" }];
    const occurrence = (day: number) =>
      ({ recurring: true, recurringEventId: "master", alsoIn, originalStart: { dateTime: new Date(2026, 10, day, 16).toISOString() } });
    const seriesStart = { dateTime: new Date(2026, 10, 4, 16).toISOString() };
    const withSeries = { accounts: [ME, WORK], series: ["RRULE:FREQ=WEEKLY"], seriesStart };
    const repeat = () => screen.getAllByRole("combobox", { name: "Repeat" })[0] as HTMLSelectElement;

    it("from a later occurrence saves only this event and says why; its repeat is locked; deleting asks as before", async () => {
      await opened(occurrence(11), withSeries);
      fireEvent.click(button("Edit"));
      expect(repeat().disabled).toBe(true);
      expect(screen.getByText(NOTE)).toBeTruthy();
      fireEvent.click(button("Save"));
      const ask = screen.getByRole("group", { name: "Save recurring event" });
      expect(within(ask).getByText(NOTE)).toBeTruthy();
      expect(within(ask).queryByRole("button", { name: "This and following events" })).toBeNull();
      expect(document.activeElement).toBe(within(ask).getByRole("button", { name: "This event" }));
      fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
      fireEvent.click(button("Delete"));
      const deleting = screen.getByRole("group", { name: "Delete recurring event" });
      expect(within(deleting).getByRole("button", { name: "This and following events" })).toBeTruthy();
      expect(within(deleting).queryByText(NOTE)).toBeNull();
    });

    it.each([
      ["FREQ=WEEKLY", "Weekly, on Wed"],
      ["FREQ=WEEKLY;BYDAY=WE", "Weekly, on Wed"],
      ["FREQ=MONTHLY;BYDAY=2WE", "Monthly, on the second Wednesday"],
      ["FREQ=MONTHLY;BYMONTHDAY=11", "Monthly, on day 11"],
      ["FREQ=YEARLY;BYMONTH=11;BYMONTHDAY=11;UNTIL=20281120", "Annually, on November 11, until November 20, 2028"],
    ])("the locked repeat %s stays the one of the series on another day of this event", async (rule, shown) => {
      const thursday = { start: new Date(2026, 10, 12, 16), end: new Date(2026, 10, 12, 17) };
      const { scope, saves } = await opened({ ...occurrence(11), ...thursday }, { ...withSeries, series: [`RRULE:${rule}`] });
      fireEvent.click(button("Edit"));
      expect(repeat().selectedOptions[0].text).toBe(shown);
      await act(() => allSettled(draftChanged, { scope, params: { startDate: "2026-11-13" } }));
      expect([repeat().disabled, repeat().selectedOptions[0].text]).toEqual([true, shown]);
      fireEvent.click(button("Save"));
      await act(async () => fireEvent.click(button("This event")));
      expect(saves.mock.calls[0][0]).toMatchObject({ scope: "this", draft: { startDate: "2026-11-13", recurrence: [`RRULE:${rule}`] } });
    });

    it("the note under the repeat goes with it while the start date is not a date", async () => {
      const { scope } = await opened(occurrence(11), withSeries);
      fireEvent.click(button("Edit"));
      await act(() => allSettled(draftChanged, { scope, params: { startDate: "" } }));
      expect(screen.queryByRole("combobox", { name: "Repeat" })).toBeNull();
      expect(screen.queryByText(NOTE)).toBeNull();
    });

    it("from the first occurrence both choices stay and the repeat can be changed", async () => {
      await opened(occurrence(4), withSeries);
      fireEvent.click(button("Edit"));
      expect(repeat().disabled).toBe(false);
      expect(screen.queryByText(NOTE)).toBeNull();
      fireEvent.click(button("Save"));
      expect(button("This event")).toBeTruthy();
      expect(button("This and following events")).toBeTruthy();
      expect(screen.queryByText(NOTE)).toBeNull();
    });

    it("a custom rule of a later occurrence can't be changed either", async () => {
      await opened(occurrence(11), { ...withSeries, series: ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE"] });
      fireEvent.click(button("Edit"));
      const controls = [
        screen.getByRole("spinbutton", { name: "Repeat every" }),
        within(screen.getByRole("group", { name: "Days of the week" })).getAllByRole("button")[0],
        screen.getByRole("radio", { name: "Never" }),
      ];
      for (const control of controls) expect(control.matches(":disabled")).toBe(true);
    });

    it("a rule changed anyway is not saved as this and following: the note says why only this event", async () => {
      const { scope } = await opened(occurrence(11), withSeries);
      fireEvent.click(button("Edit"));
      await act(() => allSettled(draftChanged, { scope, params: { recurrence: ["RRULE:FREQ=DAILY"] } }));
      fireEvent.click(button("Save"));
      const ask = screen.getByRole("group", { name: "Save recurring event" });
      expect(within(ask).getByText(NOTE)).toBeTruthy();
      expect(within(ask).queryByText(/repeat has changed/)).toBeNull();
      expect(within(ask).getByRole("button", { name: "This event" })).toBeTruthy();
      expect(within(ask).queryByRole("button", { name: "This and following events" })).toBeNull();
    });

    it("while the series start is unknown saving offers only this event without the note", async () => {
      await opened(occurrence(4), { accounts: [ME, WORK], seriesFails: true });
      fireEvent.click(button("Edit"));
      fireEvent.click(button("Save"));
      const ask = screen.getByRole("group", { name: "Save recurring event" });
      expect(within(ask).getByRole("button", { name: "This event" })).toBeTruthy();
      expect(within(ask).queryByRole("button", { name: "This and following events" })).toBeNull();
      expect(screen.queryByText(NOTE)).toBeNull();
    });

    it("while the series loads the repeat waits without the note", async () => {
      const pending = new Promise<never>(() => {});
      const scope = await appScope({ accounts: [ME, WORK], handlers: [[loadSeriesFx, () => pending]] });
      void allSettled(eventOpened, { scope, params: event(occurrence(4)) });
      await act(async () => {});
      renderIn(scope, <EventEditor />);
      fireEvent.click(button("Edit"));
      expect(repeat().disabled).toBe(true);
      expect(screen.queryByText(NOTE)).toBeNull();
      fireEvent.click(button("Save"));
      expect(button("This event")).toBeTruthy();
      noButton("This and following events");
      expect(screen.queryByText(NOTE)).toBeNull();
    });
  });

  it("no repeat chosen for an event of a series with a rule the app can't edit is a change", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=WEEKLY;BYSETPOS=2;BYDAY=MO,TU"] });
    fireEvent.click(button("Edit"));
    const repeat = screen.getAllByRole("combobox", { name: "Repeat" })[0] as HTMLSelectElement;
    expect(repeat.value).toBe("special");
    fireEvent.change(repeat, { target: { value: "none" } });
    expect(repeat.value).toBe("none");
    fireEvent.click(button("Save"));
    noButton("This event");
  });

  describe("the days of a Wednesday series from its occurrence moved to Tuesday", () => {
    const rule = "RRULE:FREQ=WEEKLY;BYDAY=WE";
    const wednesday = { dateTime: "2026-11-11T08:00:00Z", timeZone: "Europe/Warsaw" };
    const master = { id: "master", recurrence: [rule], start: { dateTime: "2026-11-04T08:00:00Z", timeZone: "Europe/Warsaw" } };
    const day = (name: string) => screen.getByRole("button", { name });
    const pressed = () => ["Mon", "Tue", "Wed"].filter((name) => day(name).getAttribute("aria-pressed") === "true");
    const form = async (line = rule) => {
      const start = new Date("2026-11-10T08:00:00Z");
      const { saves } = await opened(
        { recurring: true, recurringEventId: "master", timeZone: "Europe/Warsaw", start, end: new Date(start.getTime() + 3_600_000), originalStart: wednesday },
        { series: [line], seriesStart: master.start },
      );
      fireEvent.click(button("Edit"));
      fireEvent.change(screen.getAllByRole("combobox", { name: "Repeat" })[0], { target: { value: "custom" } });
      expect(pressed()).toEqual(["Tue"]);
      const save = async (choice: string) => {
        fireEvent.click(button("Save"));
        await act(async () => fireEvent.click(button(choice)));
        return followingRecurrence(saves.mock.calls[0][0].draft, master, 0);
      };
      return { save };
    };

    it("Wed on and Tue off stay so and are saved", async () => {
      const { save } = await form();
      fireEvent.click(day("Wed"));
      expect(pressed()).toEqual(["Tue", "Wed"]);
      fireEvent.click(day("Tue"));
      expect(pressed()).toEqual(["Wed"]);
      fireEvent.click(button("Save"));
      noButton("This event");
      fireEvent.click(button("Cancel"));
      expect(await save("This and following events")).toEqual([rule]);
    });

    const moveTo = (date: string) => fireEvent.change(input("Start date"), { target: { value: date } });

    it("the date back on the chosen day makes the event and the repeat those of the series again", async () => {
      const { save } = await form();
      fireEvent.click(day("Wed"));
      fireEvent.click(day("Tue"));
      moveTo("11/11/2026");
      expect(pressed()).toEqual(["Wed"]);
      await save("This event");
    });

    it("a chosen day the event is moved to goes on with it, as an untouched one", async () => {
      await form();
      fireEvent.click(day("Mon"));
      fireEvent.click(day("Tue"));
      moveTo("11/9/2026");
      expect(pressed()).toEqual(["Mon"]);
      moveTo("11/11/2026");
      expect(pressed()).toEqual(["Wed"]);
    });

    it.each([
      rule,
      "RRULE:FREQ=WEEKLY;WKST=MO;COUNT=10;BYDAY=WE",
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE",
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=WE;WKST=MO",
    ])("the days put back as they were are no change: this event alone can be saved, %s", async (line) => {
      const { save } = await form(line);
      fireEvent.click(day("Wed"));
      fireEvent.click(day("Wed"));
      expect(pressed()).toEqual(["Tue"]);
      await save("This event");
    });

    it("the end date's calendar closed with Esc is no change either", async () => {
      const { save } = await form("RRULE:WKST=MO;FREQ=WEEKLY;BYDAY=WE");
      const until = document.querySelector("fieldset fieldset input[data-date-field]") as HTMLInputElement;
      fireEvent.keyDown(until, { key: "F4" });
      fireEvent.keyDown(screen.getByRole("grid"), { key: "ArrowRight" });
      expect((screen.getByRole("radio", { name: "On" }) as HTMLInputElement).checked).toBe(true);
      fireEvent.keyDown(screen.getByRole("grid"), { key: "Escape" });
      expect(pressed()).toEqual(["Tue"]);
      await save("This event");
    });
  });

  it("while the series rule fails to load the repeat field is hidden", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { seriesFails: true });
    fireEvent.click(button("Edit"));
    expect(screen.queryByRole("combobox", { name: "Repeat" })).toBeNull();
  });

  it("the repeat field stays hidden for a series that failed to load when another calendar is chosen", async () => {
    const { scope } = await opened({ recurring: true, recurringEventId: "master" }, { seriesFails: true });
    fireEvent.click(button("Edit"));
    await act(() => allSettled(draftChanged, { scope, params: { calendarId: TEAM } }));
    expect(screen.queryByRole("combobox", { name: "Repeat" })).toBeNull();
  });

  it("while saving the button says so and is disabled", async () => {
    let done = () => {};
    await created({ saving: new Promise<void>((r) => (done = r)) });
    fireEvent.click(button("Save"));
    await waitFor(() => expect(button("Saving…").hasAttribute("disabled")).toBe(true));
    await act(async () => done());
  });

  it("a video call can be added to an event without one", async () => {
    const { saves } = await created();
    fireEvent.click(screen.getByRole("checkbox", { name: "Add Google Meet video call" }));
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves.mock.calls[0][0].draft.addMeet).toBe(true));
  });

  it("the mark to remind in Do not disturb is set in the form and saved", async () => {
    const { saves } = await created();
    const mark = screen.getByRole("checkbox", { name: "Remind even in Do not disturb" }) as HTMLInputElement;
    expect(mark.checked).toBe(false);
    fireEvent.click(mark);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves.mock.calls[0][0].draft.remindInQuiet).toBe(true));
  });

  it("the form of an event marked to remind in Do not disturb shows the mark", async () => {
    await opened({ remindInQuiet: true });
    fireEvent.click(button("Edit"));
    expect((screen.getByRole("checkbox", { name: "Remind even in Do not disturb" }) as HTMLInputElement).checked).toBe(true);
  });

  it("an event with a video call offers no second one", async () => {
    await opened({ meeting: { provider: "Zoom", url: "https://zoom.us/j/1" } as CalendarEvent["meeting"] });
    fireEvent.click(button("Edit"));
    expect(screen.queryByRole("checkbox", { name: "Add Google Meet video call" })).toBeNull();
  });
});

describe("guests in the form", () => {
  const guests = () => screen.getByRole("textbox", { name: "Add a guest by email" }) as HTMLInputElement;

  it("Enter, comma and leaving the field add guests; a known one is not added twice", async () => {
    const { saves } = await created();
    type(guests(), "anna@example.com");
    fireEvent.keyDown(guests(), { key: "Enter" });
    expect(guests().value).toBe("");
    type(guests(), "bob@example.com");
    fireEvent.keyDown(guests(), { key: "," });
    type(guests(), "ANNA@example.com carl@example.com");
    fireEvent.blur(guests());
    expect(screen.getByText("Guests get an email from Google about the meeting and its changes.")).toBeTruthy();
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalled());
    expect(saves.mock.calls[0][0].draft.guests).toEqual([
      { email: "anna@example.com" },
      { email: "bob@example.com" },
      { email: "carl@example.com" },
    ]);
  });

  it("a wrong address is marked and kept in the field until fixed", async () => {
    await created();
    type(guests(), "anna@");
    fireEvent.keyDown(guests(), { key: "Enter" });
    expect(guests().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("This doesn't look like an email")).toBeTruthy();
    expect(guests().value).toBe("anna@");
    type(guests(), "anna@example.com");
    expect(guests().getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByText("This doesn't look like an email")).toBeNull();
  });

  it("one wrong address among right ones adds nobody", async () => {
    await created();
    type(guests(), "anna@example.com bob");
    fireEvent.keyDown(guests(), { key: "Enter" });
    expect(guests().getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("leaving the empty field changes nothing: the question about the series stays open", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    fireEvent.click(button("Edit"));
    fireEvent.click(button("Save"));
    fireEvent.blur(guests());
    expect(screen.getByRole("group", { name: "Save recurring event" })).toBeTruthy();
  });

  it("other keys and an empty field add nobody", async () => {
    await created();
    fireEvent.keyDown(guests(), { key: "Enter" });
    type(guests(), "anna@example.com");
    fireEvent.keyDown(guests(), { key: "a" });
    expect(guests().value).toBe("anna@example.com");
    type(guests(), "   ");
    fireEvent.blur(guests());
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("a guest can be removed, the organizer and I can't; answers are shown", async () => {
    await opened({
      attendees: [
        { email: ME, self: true, organizer: true, responseStatus: "accepted" },
        { email: "anna@example.com", displayName: "Anna", responseStatus: "needsAction" },
      ],
    });
    fireEvent.click(button("Edit"));
    expect(screen.getByText("organizer")).toBeTruthy();
    expect(screen.getByText("no reply yet")).toBeTruthy();
    noButton(`Remove ${ME}`);
    fireEvent.click(button("Remove anna@example.com"));
    expect(screen.queryByText("Anna")).toBeNull();
    // only I am left: guests get no email
    expect(screen.queryByText(/Guests get an email/)).toBeNull();
  });

  it("someone else's meeting: no guest list to change", async () => {
    await opened({ organizerSelf: false, attendees: [{ email: ME, self: true, responseStatus: "accepted" }] });
    fireEvent.click(button("Edit"));
    expect(screen.queryByRole("textbox", { name: "Add a guest by email" })).toBeNull();
  });
});

describe("More in the form", () => {
  const more = () => button(/More/);

  it("closed for a plain event and lists what is inside; opens and closes by click", async () => {
    await created();
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(more().textContent).toContain("Time zone, Travel time, Color, Attachments");
    fireEvent.click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(more().textContent).not.toContain("Travel time");
    expect(screen.getByRole("radiogroup", { name: "Color" })).toBeTruthy();
    fireEvent.click(more());
    expect(screen.queryByRole("radiogroup", { name: "Color" })).toBeNull();
  });

  it("open at once when the event uses one of its fields", async () => {
    await opened({ colorId: "5" });
    fireEvent.click(button("Edit"));
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("radio", { name: "Banana" }).getAttribute("aria-checked")).toBe("true");
  });

  it("a color is picked, the calendar color brings it back", async () => {
    const { saves } = await created();
    fireEvent.click(more());
    expect(screen.getByRole("radio", { name: "Calendar color" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Tomato" }));
    expect(screen.getByRole("radio", { name: "Tomato" }).getAttribute("aria-checked")).toBe("true");
    expect(dialog()?.style.getPropertyValue("--c")).toBe("#d50000");
    expect(screen.getAllByRole("radio")).toHaveLength(12);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves.mock.calls[0][0].draft.colorId).toBe("11"));
  });

  it("travel time: the usual choices, and an unusual saved value too", async () => {
    await opened({ travelMinutes: 25 });
    fireEvent.click(button("Edit"));
    const travel = screen.getByText("Travel time").parentElement?.querySelector("select") as HTMLSelectElement;
    expect(travel.value).toBe("25");
    expect([...travel.options].map((o) => Number(o.value))).toEqual([0, 5, 10, 15, 25, 30, 45, 60, 90, 120]);
    expect(travel.options[0].text).toBe("None");
    fireEvent.change(travel, { target: { value: "60" } });
    expect(travel.value).toBe("60");
  });

  it("another time zone shows the time in mine", async () => {
    await created();
    fireEvent.click(more());
    expect(screen.queryByText(/^Your time:/)).toBeNull();
    const zone = screen.getByText("Time zone").parentElement?.querySelector("select") as HTMLSelectElement;
    fireEvent.change(zone, { target: { value: OTHER_ZONE } });
    const start = fromZoned("2026-11-11", "09:00", OTHER_ZONE);
    expect(screen.getByText(/^Your time:/).textContent).toContain(`${formatShortDate(start)}, ${formatTimeRange(start, fromZoned("2026-11-11", "10:00", OTHER_ZONE))}`);
  });

  it("the time in mine is that of the event, and is not shown while a date is missing", async () => {
    const { scope } = await opened({ timeZone: OTHER_ZONE });
    fireEvent.click(button("Edit"));
    expect(screen.getByText(/^Your time:/).textContent).toContain(formatTimeRange(event().start, event().end));
    for (const empty of [{ endDate: "" }, { startDate: "" }]) {
      await act(() => allSettled(draftChanged, { scope, params: empty }));
      expect(screen.queryByText(/^Your time:/)).toBeNull();
    }
  });

  it("the time in mine ends when the event ends, also with an end zone of its own and over a clock change", async () => {
    // a flight that lands in another zone; a night when the clocks of New York and Berlin go back, an hour of it twice
    const cases = [
      { start: new Date("2026-11-10T16:00:00Z"), end: new Date("2026-11-10T18:05:00Z"), timeZone: OTHER_ZONE, endTimeZone: "Europe/London" },
      { start: new Date("2026-11-01T03:30:00Z"), end: new Date("2026-11-01T06:30:00Z"), timeZone: "America/New_York", endTimeZone: "Europe/London" },
      { start: new Date("2026-10-24T22:30:00Z"), end: new Date("2026-10-25T01:30:00Z"), timeZone: "Europe/Berlin" },
    ];
    for (const over of cases) {
      await opened(over);
      fireEvent.click(button("Edit"));
      const [day, lastDay] = [over.start, over.end].map((x) => formatShortDate(x));
      const text = day === lastDay ? `${day}, ${formatTimeRange(over.start, over.end)}` : `${day}, ${formatTime(over.start)} — ${lastDay}, ${formatTime(over.end)}`;
      const note = screen.queryByText(/^Your time:/)?.textContent;
      if (over.timeZone === localTimeZone()) expect(note).toBeUndefined();
      else expect(note).toBe(`Your time: ${text}`);
      cleanup();
    }
  });

  it("attachments: a Drive link is added once, other links are refused, a file can be removed", async () => {
    const { saves } = await created();
    fireEvent.click(more());
    const link = () => screen.getByRole("textbox", { name: "Paste a Google Drive link" }) as HTMLInputElement;
    type(link(), "https://example.com/file");
    fireEvent.keyDown(link(), { key: "Enter" });
    expect(screen.getByText("Only links to Google Drive files can be attached")).toBeTruthy();
    expect(link().getAttribute("aria-invalid")).toBe("true");
    type(link(), "https://drive.google.com/file/d/abc/view");
    expect(link().getAttribute("aria-invalid")).toBe("false");
    fireEvent.keyDown(link(), { key: "Enter" });
    type(link(), "https://drive.google.com/file/d/abc/view");
    fireEvent.blur(link());
    expect(screen.getAllByText("Google Drive")).toHaveLength(1);
    fireEvent.keyDown(link(), { key: "Enter" });
    expect(screen.queryByText("Only links to Google Drive files can be attached")).toBeNull();

    type(link(), "https://docs.google.com/document/d/doc1/edit");
    fireEvent.blur(link());
    fireEvent.click(button("Remove Google Drive"));
    expect(screen.queryByText("Google Drive")).toBeNull();
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalled());
    expect(saves.mock.calls[0][0].draft.attachments).toEqual([
      expect.objectContaining({ fileUrl: "https://docs.google.com/document/d/doc1/edit", title: "Google Docs" }),
    ]);
  });

  it("no more attachments past the limit", async () => {
    const files = Array.from({ length: 25 }, (_, i) => ({ fileUrl: `https://drive.google.com/file/d/${i}/view`, title: `File ${i}` }));
    await opened({ attachments: files });
    fireEvent.click(button("Edit"));
    expect(screen.queryByRole("textbox", { name: "Paste a Google Drive link" })).toBeNull();
  });

  it("someone else's meeting has no attachments field", async () => {
    await opened({ organizerSelf: false, attendees: [{ email: ME, self: true }] });
    fireEvent.click(button("Edit"));
    fireEvent.click(more());
    expect(screen.queryByRole("textbox", { name: "Paste a Google Drive link" })).toBeNull();
    expect(more().textContent).not.toContain("Attachments");
  });
});

describe("draft opened from elsewhere", () => {
  it("quick add's draft opens as a new event form", async () => {
    const draft: EventDraft = {
      calendarId: MINE,
      title: "Lunch",
      allDay: false,
      startDate: "2026-11-11",
      startTime: "13:00",
      endDate: "2026-11-11",
      endTime: "14:00",
      location: "",
      description: "",
      recurrence: [],
    };
    await show({ open: [draftOpened, draft] });
    expect((screen.getByPlaceholderText("Title") as HTMLInputElement).value).toBe("Lunch");
    expect(screen.queryByRole("checkbox", { name: "Add Google Meet video call" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Add a guest by email" })).toBeNull();
    expect((screen.getByRole("combobox", { name: "Reminder" }) as HTMLSelectElement).selectedOptions[0].text).toBe("As in the calendar");
  });
});

describe("details of the card and the form", () => {
  // a date of another year is shown with its year
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 10, 12) }));
  afterEach(() => void vi.useRealTimers());

  const cls = (el: Element | null | undefined) => el?.className ?? "";

  it("the occurrences question: deleting is red without a fill, saving offers this event first", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    fireEvent.click(button("Delete"));
    expect(cls(button("This event"))).toContain("danger");
    expect(cls(button("This event"))).not.toContain("accentGlass");
    expect(cls(button("This and following events"))).toContain("danger");
    expect(document.activeElement).toBe(button("This event"));
    fireEvent.click(button("Cancel"));
    fireEvent.click(button("Edit"));
    fireEvent.click(button("Save"));
    expect(cls(button("This event"))).toContain("accentGlass");
    expect(cls(button("This event"))).not.toContain("danger");
    expect(cls(button("This and following events"))).not.toContain("accentGlass");
    expect(cls(button("This and following events"))).not.toContain("danger");
  });

  it("with a changed rule this and following is the main choice; deleting still asks about this event", async () => {
    await opened({ recurring: true, recurringEventId: "master" }, { series: ["RRULE:FREQ=DAILY"] });
    fireEvent.click(button("Edit"));
    const repeat = screen.getAllByRole("combobox", { name: "Repeat" })[0] as HTMLSelectElement;
    const other = [...repeat.options].find((o) => !["none", repeat.value, "special", "custom", "loading"].includes(o.value));
    fireEvent.change(repeat, { target: { value: other?.value } });
    fireEvent.click(button("Save"));
    expect(cls(button("This and following events"))).toContain("accentGlass");
    expect(document.activeElement).toBe(button("This and following events"));
    fireEvent.click(button("Cancel"));
    fireEvent.click(button("Delete"));
    expect(button("This event")).toBeTruthy();
    expect(screen.queryByText(/repeat has changed/)).toBeNull();
  });

  it.each([
    ["America/Los_Angeles", new Date("2026-11-12T17:00:00Z")],
    [undefined, new Date(2026, 10, 12, 9)],
  ])("the card of the last event, moved to a later hour, names the day of a series that ends exactly with it: %s", async (timeZone, start) => {
    const until = start.toISOString().replace(/[-:]|\.\d+/g, "");
    const later = (hours: number) => new Date(start.getTime() + hours * 3_600_000);
    await opened(
      { recurring: true, recurringEventId: "master", timeZone, start: later(1), end: later(2), originalStart: { dateTime: start.toISOString() } },
      { series: [`RRULE:FREQ=DAILY;UNTIL=${until}`] },
    );
    expect(screen.getByText(/until November 12, 2026/)).toBeTruthy();
  });

  it.each([
    ["Europe/Warsaw", "Asia/Tokyo", "2026-11-11T22:30:00Z"],
    ["Custom Zone", "Europe/Warsaw", "2026-11-11T22:30:00Z"],
    ["Custom Zone", undefined, new Date(2026, 10, 11, 9).toISOString()],
  ])("the card and the form know the rule of a series in %s whose event is in %s", async (seriesZone, timeZone, at) => {
    const start = new Date(at);
    await opened(
      { recurring: true, recurringEventId: "master", timeZone, start, end: new Date(start.getTime() + 3_600_000), originalStart: { dateTime: at, timeZone: seriesZone } },
      { series: ["RRULE:FREQ=MONTHLY;BYDAY=2WE"] },
    );
    expect(screen.getByText("Monthly, on the second Wednesday")).toBeTruthy();
    fireEvent.click(button("Edit"));
    expect((screen.getAllByRole("combobox", { name: "Repeat" })[0] as HTMLSelectElement).selectedOptions[0].text).toMatch(/^Monthly, on the second (Wednesday|Thursday)$/);
  });

  it("an event whose original date cannot be read opens in the card and in the form, and is saved alone", async () => {
    const { saves } = await opened(
      { recurring: true, recurringEventId: "master", timeZone: "Europe/Warsaw", originalStart: { dateTime: "2026-13-45T99:00:00Z" } },
      { series: ["RRULE:FREQ=DAILY"] },
    );
    expect(screen.getByText("Daily")).toBeTruthy();
    fireEvent.click(button("Edit"));
    expect((screen.getAllByRole("combobox", { name: "Repeat" })[0] as HTMLSelectElement).selectedOptions[0].text).toBe("Daily");
    fireEvent.click(button("Save"));
    await act(async () => fireEvent.click(button("This event")));
    expect(saves.mock.calls[0][0].scope).toBe("this");
  });

  it("the card of an event made all day reads the rule by the zone of its series", async () => {
    await opened(
      {
        recurring: true, recurringEventId: "master", allDay: true, start: new Date(2026, 10, 12), end: new Date(2026, 10, 13),
        originalStart: { dateTime: "2026-11-11T22:30:00Z", timeZone: "Asia/Tokyo" },
      },
      { series: ["RRULE:FREQ=MONTHLY;BYDAY=2TH"] },
    );
    expect(screen.getByText("Monthly, on the second Thursday")).toBeTruthy();
  });

  it.each([
    ["America/Los_Angeles", "2026-11-12T01:00:00Z"],
    ["Asia/Tokyo", "2026-11-10T22:00:00Z"],
    [undefined, new Date(2026, 10, 11, 9).toISOString()],
  ])("the card of an event whose place in the series is not known takes the day of the rule from its start: %s", async (timeZone, at) => {
    const start = new Date(at);
    await opened(
      { recurring: true, recurringEventId: "master", timeZone, start, end: new Date(start.getTime() + 3_600_000), originalStart: undefined },
      { series: ["RRULE:FREQ=WEEKLY"] },
    );
    expect(screen.getByText("Weekly, on Wed")).toBeTruthy();
  });

  it("while the series rule loads, the repeat list waits", async () => {
    const pending = new Promise<never>(() => {});
    const scope = await appScope({ handlers: [[loadSeriesFx, () => pending]] });
    void allSettled(eventOpened, { scope, params: event({ recurring: true, recurringEventId: "master" }) });
    await act(async () => {});
    renderIn(scope, <EventEditor />);
    expect(screen.getByText("Recurring event.")).toBeTruthy();
    fireEvent.click(button("Edit"));
    expect((screen.getAllByRole("combobox", { name: "Repeat" })[0] as HTMLSelectElement).disabled).toBe(true);
  });

  it("an answer that failed shows its error on the card", async () => {
    const scope = await appScope({ handlers: [[rsvpFx, async () => Promise.reject({ kind: "network", message: "No internet" })]] });
    await allSettled(eventOpened, {
      scope,
      params: event({ organizerSelf: false, attendees: [{ email: ME, self: true, responseStatus: "needsAction" }] }),
    });
    renderIn(scope, <EventEditor />);
    expect(dialog()?.querySelector("[class*=error]")).toBeNull();
    fireEvent.click(button("Yes"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("No internet"));
  });

  it("the current answer is the key in the event's color", async () => {
    await opened({ organizerSelf: false, attendees: [{ email: ME, self: true, responseStatus: "accepted" }] });
    expect(cls(button("Yes"))).toContain("accentGlass");
    expect(cls(button("No"))).not.toContain("accentGlass");
  });

  it("Join is the key in the event's color for a call and gets the focus, Edit otherwise; Delete when opened by the Delete key", async () => {
    await opened({ meeting: { provider: "Zoom", url: "https://zoom.us/j/1" } as CalendarEvent["meeting"] });
    expect(document.activeElement).toBe(button(/Join/));
    expect(cls(button(/Join/))).toContain("accentGlass");
    expect(cls(button("Edit"))).toContain("glass");
    expect(cls(button("Edit"))).not.toContain("accentGlass");
    cleanup();
    await opened();
    expect(document.activeElement).toBe(button("Edit"));
    expect(cls(button("Edit"))).toContain("accentGlass");
    cleanup();
    const scope = await appScope();
    await allSettled(eventOpened, { scope, params: event() });
    await allSettled(deleteArmed, { scope });
    renderIn(scope, <EventEditor />);
    expect(document.activeElement).toBe(button("Delete"));
  });

  it("the form focuses the title, not Delete", async () => {
    await opened();
    fireEvent.click(button("Edit"));
    expect(document.activeElement).toBe(screen.getByPlaceholderText("Title"));
  });

  it("an event in a calendar the app doesn't list names its id", async () => {
    await opened({ calendarId: "gone@example.com\u0000old" }, { accounts: [ME, WORK] });
    expect(screen.getByText("gone@example.com\u0000old", { exact: false })).toBeTruthy();
  });

  it("a subscription calendar has no account name even with several accounts", async () => {
    const feed = calendar("feed\u0000ics", { name: "Matches", feed: true, accessRole: "reader" });
    await opened({ calendarId: feed.id, account: ME }, { accounts: [ME, WORK], calendars: [...CALENDARS, feed] });
    expect(screen.getByText("Matches")).toBeTruthy();
    expect(screen.queryByText(ME)).toBeNull();
  });

  it("the same meeting in calendars the app doesn't list names their ids", async () => {
    await opened({ alsoIn: [{ calendarId: WORK_CAL, id: "w1" }, { calendarId: "x\u0000y", id: "y1" }] }, { accounts: [ME, WORK] });
    expect(screen.getByText(`Also in: ${WORK}, x\u0000y`)).toBeTruthy();
  });

  it("two overlaps are listed together", async () => {
    const other = (key: string, title: string) => event({ key, id: key, calendarId: WORK_CAL, account: WORK, title });
    await opened({}, { accounts: [ME, WORK], events: [event(), other("a", "Call"), other("b", "Lunch")] });
    const time = formatTimeRange(event().start, event().end);
    expect(screen.getByText(`Overlaps with: Call ${time} (${WORK}), Lunch ${time} (${WORK})`)).toBeTruthy();
  });

  it("an event in another zone shows its clock", async () => {
    await opened({ timeZone: OTHER_ZONE });
    const range = formatTimeRange(wallClock(event().start, OTHER_ZONE), wallClock(event().end, OTHER_ZONE));
    expect(screen.getByText((text) => text.startsWith(`${range} (GMT`)).textContent).toContain(OTHER_ZONE.split("/")[1].replace("_", " "));
  });

  /** "Tokyo: Fri, Nov 13, 1:00 AM" */
  const line = (city: string, instant: Date, zone: string) => {
    const wall = wallClock(instant, zone);
    return `${city}: ${formatShortDate(wall)}, ${formatTime(wall)}`;
  };
  const flight = { start: new Date("2026-11-12T16:00:00Z"), end: new Date("2026-11-12T18:05:00Z"), timeZone: "Asia/Tokyo", endTimeZone: "Europe/London" };

  it("an event that ends in another zone has a line for each end on the card, also when it starts in mine", async () => {
    await opened(flight);
    expect([line("Tokyo", flight.start, "Asia/Tokyo"), line("London", flight.end, "Europe/London")].map((x) => Boolean(screen.getByText(x)))).toEqual([true, true]);
    expect(line("Tokyo", flight.start, "Asia/Tokyo")).toBe("Tokyo: Fri, Nov 13, 1:00 AM");
    expect(line("London", flight.end, "Europe/London")).toBe("London: Thu, Nov 12, 6:05 PM");
    expect(screen.queryByText(/GMT/)).toBeNull();
    cleanup();
    const home = localTimeZone();
    await opened({ ...flight, timeZone: home, endTimeZone: OTHER_ZONE });
    expect(screen.getByText(line(OTHER_ZONE.split("/")[1].replace("_", " "), flight.end, OTHER_ZONE))).toBeTruthy();
    expect(screen.getByText((text) => text.endsWith(line("", flight.start, home)))).toBeTruthy();
    cleanup();
    await opened({ timeZone: home });
    expect(document.querySelector("[class*=note]")).toBeNull();
  });

  it("a zone of the end alone is kept, the zone of this computer too", () => {
    const end = { dateTime: "2026-11-12T11:00:00Z", timeZone: localTimeZone() };
    const raw = { id: "e1", status: "confirmed", summary: "Call", start: { dateTime: "2026-11-12T10:00:00Z" }, end };
    expect(toCalendarEvent(MINE, raw as never)).toMatchObject({ endTimeZone: localTimeZone() });
  });

  it("two names of one zone are one zone, so the card has a single line, and none on a computer in that zone", async () => {
    const at = (zone: string) => ({ dateTime: "2026-11-12T10:00:00+05:30", timeZone: zone });
    const raw = { id: "e1", status: "confirmed", summary: "Call", start: at("Asia/Calcutta"), end: { ...at("Asia/Kolkata"), dateTime: "2026-11-12T11:00:00+05:30" } };
    const { timeZone, endTimeZone, start, end } = toCalendarEvent(MINE, raw as never) as CalendarEvent;
    await opened({ timeZone, endTimeZone, start, end });
    expect(screen.queryByText(/^(Calcutta|Kolkata): /)).toBeNull();
    const here = ["Asia/Calcutta", "Asia/Kolkata"].includes(localTimeZone());
    expect(document.querySelectorAll("[class*=note]")).toHaveLength(here ? 0 : 1);
  });

  it("the form says when the event ends in its own zone, follows the fields and stops when one zone is left", async () => {
    const { scope } = await opened(flight);
    fireEvent.click(button("Edit"));
    const note = () => screen.queryByText(/^London: /);
    const ends = () => [screen.getByLabelText("End date"), screen.getByLabelText("End time")];
    expect(note()?.textContent).toBe("London: Thu, Nov 12, 6:05 PM");
    expect(ends().map((x) => x.getAttribute("aria-describedby"))).toEqual([note()?.id, note()?.id]);
    expect(note()?.id).toBeTruthy();
    await act(() => allSettled(draftChanged, { scope, params: { endTime: "04:35" } }));
    expect(note()?.textContent).toBe("London: Thu, Nov 12, 7:35 PM");
    await act(() => allSettled(draftChanged, { scope, params: { endDate: "" } }));
    expect(note()).toBeNull();
    await act(() => allSettled(draftChanged, { scope, params: { endDate: "2026-11-13" } }));
    expect(note()).not.toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect(note()).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    // the choice of a zone holds for both ends, and so does the save
    const zone = screen.getByText("Time zone").parentElement?.querySelector("select") as HTMLSelectElement;
    fireEvent.change(zone, { target: { value: "America/New_York" } });
    expect(note()).toBeNull();
    expect(screen.queryByText(/^London|^New York: /)).toBeNull();
    expect(ends().map((x) => x.hasAttribute("aria-describedby"))).toEqual([false, false]);
  });

  it("over a clock change each end has the clock of its zone at that moment", async () => {
    // New York goes back at 06:00 UTC on November 1, London went back a week before
    await opened({ start: new Date("2026-11-01T05:30:00Z"), end: new Date("2026-11-01T07:30:00Z"), timeZone: "Europe/London", endTimeZone: "America/New_York" });
    expect(screen.getByText("New York: Sun, Nov 1, 2:30 AM")).toBeTruthy();
    expect(screen.getByText("London: Sun, Nov 1, 5:30 AM")).toBeTruthy();
  });

  it("a declined guest is struck out on the card", async () => {
    await opened({ attendees: [{ email: "anna@example.com", responseStatus: "declined" }, { email: "bob@example.com" }] });
    expect(cls(screen.getByText("anna@example.com").parentElement)).toContain("declined");
    expect(cls(screen.getByText("bob@example.com").parentElement)).not.toContain("declined");
  });

  it("all-day: dates only, no time zone and travel under More", async () => {
    await created();
    const times = () => document.querySelector("[class*=times]");
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect(cls(times())).toContain("datesOnly");
    expect(button(/More/).textContent).toBe("MoreColor, Attachments");
    fireEvent.click(screen.getByRole("checkbox", { name: "All day" }));
    expect(cls(times())).not.toContain("datesOnly");
    expect(button(/More/).textContent).toBe("MoreTime zone, Travel time, Color, Attachments");
  });

  it("someone else's meeting lists no attachments under More", async () => {
    await opened({ organizerSelf: false, attendees: [{ email: ME, self: true }] });
    fireEvent.click(button("Edit"));
    expect(button(/More/).textContent).toBe("MoreTime zone, Travel time, Color");
  });

  it("the More arrow turns when open", async () => {
    await created();
    const arrow = () => button(/More/).querySelector("[aria-hidden]");
    expect(cls(arrow())).not.toContain("moreOpen");
    fireEvent.click(button(/More/));
    expect(cls(arrow())).toContain("moreOpen");
  });

  it("More is open at once for travel time, its own zone or a separate end zone", async () => {
    for (const over of [{ travelMinutes: 30 }, { timeZone: OTHER_ZONE }, { endTimeZone: OTHER_ZONE }]) {
      await opened(over);
      fireEvent.click(button("Edit"));
      expect(button(/More/).getAttribute("aria-expanded")).toBe("true");
      cleanup();
    }
    await opened({ allDay: true, start: new Date(2026, 10, 11), end: new Date(2026, 10, 12), travelMinutes: 30 });
    fireEvent.click(button("Edit"));
    expect(button(/More/).getAttribute("aria-expanded")).toBe("false");
  });

  it("the calendar color is the first swatch; only the chosen one is marked", async () => {
    await created();
    fireEvent.click(button(/More/));
    const radios = screen.getAllByRole("radio");
    expect(cls(radios[0])).toContain("calendarColor");
    expect(cls(radios[1])).not.toContain("calendarColor");
    expect(cls(radios[0])).toContain("colorOn");
    expect(cls(radios[1])).not.toContain("colorOn");
    expect(radios.filter((r) => r.getAttribute("aria-checked") === "true")).toHaveLength(1);
  });

  it("the swatches are told apart when they are drawn again: React warns of none", async () => {
    const warned = vi.spyOn(console, "error").mockImplementation(() => {});
    await created();
    fireEvent.click(button(/More/));
    expect(screen.getAllByRole("radio")).toHaveLength(12);
    expect(warned).not.toHaveBeenCalled();
    warned.mockRestore();
  });

  it("calendars of several accounts: each group has only its account's calendars", async () => {
    await created({ accounts: [ME, WORK] });
    const select = screen.getAllByRole("combobox")[1] as HTMLSelectElement;
    const groups = [...select.querySelectorAll("optgroup")].map((g) => [...g.querySelectorAll("option")].map((o) => o.text));
    expect(groups).toEqual([["Personal", "Team"], ["Work"]]);
  });

  it("a form error shows only when there is one", async () => {
    await created();
    expect(dialog()?.querySelector("[class*=error]")).toBeNull();
    type(screen.getByLabelText("End time"), "08:00");
    fireEvent.click(button("Save"));
    expect(await screen.findByText("The event ends before it starts")).toBeTruthy();
  });

  it("submitting the form doesn't reload the page", async () => {
    const { saves } = await created();
    type(screen.getByPlaceholderText("Title"), "Gym");
    expect(fireEvent.submit(screen.getByPlaceholderText("Title").closest("form") as HTMLFormElement)).toBe(false);
    await waitFor(() => expect(saves).toHaveBeenCalled());
  });

  it("a saved form gives the keys back to the calendar", async () => {
    await created();
    expect(isCovered()).toBe(true);
    type(screen.getByPlaceholderText("Title"), "Gym");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(isCovered()).toBe(false);
  });

  it("the form's cross closes it, its Delete deletes", async () => {
    await created();
    fireEvent.click(button("Close"));
    expect(dialog()).toBeNull();
    cleanup();
    const { deletes } = await opened();
    fireEvent.click(button("Edit"));
    fireEvent.click(button("Delete"));
    await waitFor(() => expect(deletes).toHaveBeenCalled());
  });

  it("with nothing open Esc does nothing", async () => {
    const scope = await appScope();
    const closes = vi.fn();
    createWatch({ unit: editorClosed, scope, fn: closes });
    renderIn(scope, <EventEditor />);
    key("Escape");
    expect(closes).not.toHaveBeenCalled();
  });

  it("the card stands beside the block it was opened from", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const box = { x: 100, y: 100, top: 100, left: 100, right: 200, bottom: 160, width: 100, height: 60, toJSON: () => ({}) };
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box as DOMRect);
    const main = document.createElement("main");
    main.innerHTML = '<button data-event-key="k1">Dentist</button>';
    document.body.append(main);
    (main.firstElementChild as HTMLElement).focus();
    await opened();
    expect(cls(dialog())).toContain("beside");
    expect(cls(dialog()?.parentElement)).toContain("clear");
    cleanup();
    main.remove();
    await opened();
    expect(cls(dialog())).not.toContain("beside");
    expect(cls(dialog()?.parentElement)).not.toContain("clear");
    rect.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe("guest and attachment fields in detail", () => {
  const guests = () => screen.getByRole("textbox", { name: "Add a guest by email" }) as HTMLInputElement;
  const link = () => screen.getByRole("textbox", { name: "Paste a Google Drive link" }) as HTMLInputElement;

  it("an address must be whole: nothing before or after it", async () => {
    await created();
    expect(guests().getAttribute("aria-invalid")).toBe("false");
    for (const bad of ["@anna@example.com", "anna@example.com@"]) {
      type(guests(), bad);
      fireEvent.blur(guests());
      expect(guests().getAttribute("aria-invalid")).toBe("true");
    }
  });

  it("separators around addresses are ignored", async () => {
    const { saves } = await created();
    type(guests(), " anna@example.com;; bob@example.com, ");
    fireEvent.blur(guests());
    expect(guests().getAttribute("aria-invalid")).toBe("false");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalled());
    expect(saves.mock.calls[0][0].draft.guests).toEqual([{ email: "anna@example.com" }, { email: "bob@example.com" }]);
  });

  it("Enter with an address is kept from the form; an empty one is not", async () => {
    await created();
    type(guests(), "anna@example.com");
    expect(fireEvent.keyDown(guests(), { key: "Enter" })).toBe(false);
    expect(fireEvent.keyDown(guests(), { key: "Enter" })).toBe(true);
    type(guests(), "   ");
    expect(fireEvent.keyDown(guests(), { key: "," })).toBe(true);
  });

  it("a no-break space alone, as left by a paste, is neither an address nor a link", async () => {
    await created();
    fireEvent.click(button(/More/));
    for (const field of [guests(), link()]) {
      type(field, "\u00a0");
      expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(true);
      fireEvent.blur(field);
      expect(field.getAttribute("aria-invalid")).toBe("false");
    }
  });

  it("names are shown instead of addresses; removing one keeps the rest", async () => {
    const { saves } = await opened({
      attendees: [
        { email: ME, self: true, organizer: true },
        { email: "anna@example.com", displayName: "Anna" },
        { email: "bob@example.com" },
      ],
    });
    fireEvent.click(button("Edit"));
    expect(screen.getByText("Anna").getAttribute("title")).toBe("anna@example.com");
    fireEvent.click(button("Remove anna@example.com"));
    expect(screen.getByText("bob@example.com")).toBeTruthy();
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalled());
    expect(saves.mock.calls[0][0].draft.guests?.map((g) => g.email)).toEqual([ME, "bob@example.com"]);
  });

  it("neither the organizer nor I can be removed, whoever organizes", async () => {
    await opened({ attendees: [{ email: "boss@example.com", organizer: true }, { email: ME, self: true }] });
    fireEvent.click(button("Edit"));
    noButton("Remove boss@example.com");
    noButton(`Remove ${ME}`);
  });

  it("attachments: a blank link is no error, only Enter adds, an empty Enter is not kept", async () => {
    await created();
    fireEvent.click(button(/More/));
    expect(link().getAttribute("aria-invalid")).toBe("false");
    expect(document.querySelector("[class*=files]")).toBeNull();
    type(link(), "   ");
    fireEvent.blur(link());
    expect(link().getAttribute("aria-invalid")).toBe("false");
    expect(fireEvent.keyDown(link(), { key: "Enter" })).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    type(link(), "not a link");
    fireEvent.keyDown(link(), { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toBe(t.editor.badAttachment);
    type(link(), "https://drive.google.com/file/d/abc/view");
    fireEvent.keyDown(link(), { key: "a" });
    expect(screen.queryByText("Google Drive")).toBeNull();
    expect(fireEvent.keyDown(link(), { key: "Enter" })).toBe(false);
    expect(screen.getByText("Google Drive")).toBeTruthy();
  });

  it("the time in my zone covers both dates when the event crosses midnight", async () => {
    await created();
    fireEvent.click(button(/More/));
    const zone = screen.getByText("Time zone").parentElement?.querySelector("select") as HTMLSelectElement;
    fireEvent.change(zone, { target: { value: OTHER_ZONE } });
    type(screen.getByLabelText("End date"), "11/13/2026");
    expect(screen.getByText(/^Your time:/).textContent).toContain(" — ");
  });

  it.each([
    ["Start date", ""],
    ["Start date", "11/31/2026"],
    ["End date", "13/1/2026"],
    ["Start time", "24:30"],
    ["End time", "10:70"],
  ])("%s %j is not saved: Save leaves the form open and says why", async (name, text) => {
    const { saves } = await created();
    const field = screen.getByLabelText(name) as HTMLInputElement;
    const before = field.value;
    type(field, text);
    fireEvent.blur(field);
    fireEvent.click(button("Save"));
    await act(async () => {});
    expect(saves).not.toHaveBeenCalled();
    expect([field.value, field.validationMessage]).toEqual([text, "Check the date and time"]);
    type(field, before);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(saves).toHaveBeenCalled());
  });

  it("a series that ends before its start is not saved and says why", async () => {
    const { saves } = await created();
    const repeat = screen.getByRole("combobox", { name: "Repeat" });
    fireEvent.change(repeat, { target: { value: "weekly" } });
    fireEvent.change(repeat, { target: { value: "custom" } });
    const until = document.querySelectorAll<HTMLInputElement>("[data-date-field]")[2];
    type(until, "11/20/2026");
    fireEvent.blur(until);
    type(screen.getByLabelText("Start date"), "12/1/2026");
    fireEvent.click(button("Save"));
    expect(await screen.findByText("The repeat ends before the event starts")).toBeTruthy();
    expect(saves).not.toHaveBeenCalled();
  });

  it.each([
    ["This event", "this"],
    ["This and following events", "following"],
  ])("a wrong time does not stand in the way of deleting: %s", async (name, scope) => {
    const { deletes } = await opened({ recurringEventId: "s" });
    fireEvent.click(button("Edit"));
    type(screen.getByLabelText("Start time"), "24:30");
    fireEvent.click(button("Delete"));
    fireEvent.click(await screen.findByRole("button", { name }));
    await waitFor(() => expect(deletes).toHaveBeenCalledWith(expect.objectContaining({ scope })));
  });

  it("the question about the series does not save a wrong time typed while it is open", async () => {
    const { saves } = await opened({ recurringEventId: "s" });
    fireEvent.click(button("Edit"));
    type(input("Location"), "Room 5");
    fireEvent.click(button("Save"));
    const answers = [await screen.findByRole("button", { name: "This event" }), button("This and following events")];
    type(screen.getByLabelText("Start time"), "24:30");
    for (const answer of answers) fireEvent.click(answer);
    await act(async () => {});
    expect(saves).not.toHaveBeenCalled();
  });
});

it.each([["demo", false], [ME, true]])("that Google emails the guests is said only outside the preview: %s", async (account, said) => {
  await created({ accounts: [account], calendars: [calendar(`${account}\u0000primary`)] });
  const guest = screen.getByPlaceholderText(t.editor.addGuest);
  fireEvent.change(guest, { target: { value: "anna@example.com" } });
  fireEvent.keyDown(guest, { key: "Enter" });
  expect(screen.getByText("anna@example.com")).toBeTruthy();
  expect(screen.queryByText(t.editor.invitesNote) !== null).toBe(said);
});

it.each([["demo", false], [ME, true]])("a Google Meet call is offered only outside the preview: %s", async (account, offered) => {
  await created({ accounts: [account], calendars: [calendar(`${account}\u0000primary`)] });
  expect(dialog()).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: t.editor.addMeet }) !== null).toBe(offered);
});
