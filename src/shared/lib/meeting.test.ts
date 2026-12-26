import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eventPageInAccount, fileInAccount, findMeeting, findMeetingInText, inAccount, isJoinable, shortPlace } from "./meeting";

describe("findMeeting", () => {
  it("takes the video entry point of conferenceData first", () => {
    expect(
      findMeeting({
        hangoutLink: "https://meet.google.com/aaa-bbbb-ccc",
        conferenceData: {
          conferenceSolution: { name: "Zoom Meeting" },
          entryPoints: [
            { entryPointType: "phone", uri: "tel:+1-555-0100" },
            { entryPointType: "video", uri: "https://us02web.zoom.us/j/8123456789?pwd=abc" },
          ],
        },
      }),
    ).toEqual({ url: "https://us02web.zoom.us/j/8123456789?pwd=abc", provider: "Zoom" });
  });

  it("names an unknown conference by its solution", () => {
    expect(
      findMeeting({
        conferenceData: { conferenceSolution: { name: "Acme Rooms" }, entryPoints: [{ entryPointType: "video", uri: "https://rooms.acme.example/x" }] },
      }),
    ).toEqual({ url: "https://rooms.acme.example/x", provider: "Acme Rooms" });
  });

  it("falls back to hangoutLink", () => {
    expect(findMeeting({ hangoutLink: "https://meet.google.com/abc-defg-hij" })).toEqual({
      url: "https://meet.google.com/abc-defg-hij",
      provider: "Google Meet",
    });
  });

  it("finds links in the location and in HTML descriptions", () => {
    expect(findMeeting({ location: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=%7b%7d" })?.provider).toBe(
      "Microsoft Teams",
    );
    const description =
      'Join: <a href="https://acme.zoom.us/j/5551234?pwd=x1&amp;from=addon">https://acme.zoom.us/j/5551234?pwd=x1&amp;from=addon</a>.';
    expect(findMeeting({ description })).toEqual({ url: "https://acme.zoom.us/j/5551234?pwd=x1&from=addon", provider: "Zoom" });
    expect(findMeeting({ description: "Созвон: https://telemost.yandex.ru/j/12345678901234." })).toEqual({
      url: "https://telemost.yandex.ru/j/12345678901234",
      provider: "Telemost",
    });
  });

  it("a link with thousands of dots does not hold the window", () => {
    const started = performance.now();
    expect(findMeetingInText(`https://meet.google.com/abc-defg-hij${".".repeat(100_000)}x`)).toBeDefined();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("ignores ordinary links and events without a call", () => {
    expect(findMeeting({ description: "Agenda: https://docs.google.com/document/d/1 and https://zoom.us/pricing" })).toBeUndefined();
    expect(findMeeting({ location: "Office, room 4" })).toBeUndefined();
    expect(findMeeting({})).toBeUndefined();
  });
});

describe("isJoinable", () => {
  const start = new Date(2026, 10, 4, 10, 0);
  const end = new Date(2026, 10, 4, 11, 0);
  it("from 15 minutes before the start until the end", () => {
    expect(isJoinable(start, end, new Date(2026, 10, 4, 9, 44))).toBe(false);
    expect(isJoinable(start, end, new Date(2026, 10, 4, 9, 45))).toBe(true);
    expect(isJoinable(start, end, new Date(2026, 10, 4, 10, 30))).toBe(true);
    expect(isJoinable(start, end, end)).toBe(false);
  });
});

describe("shortPlace", () => {
  const zoom = { url: "https://us02web.zoom.us/j/81234567890?pwd=calm", provider: "Zoom" };

  it("a place with the call's address reads as the service, also when the call opens in an account", () => {
    const lookup = { url: "https://meet.google.com/lookup/abcdef?authuser=me%40gmail.com", provider: "Google Meet" };
    expect(shortPlace("https://meet.google.com/lookup/abcdef", lookup)).toBe("Google Meet");
  });

  it("a call link in the place reads as the service, not the long address", () => {
    expect(shortPlace(zoom.url, zoom)).toBe("Zoom");
  });

  it("another link reads as its site", () => {
    expect(shortPlace("https://maps.example.com/place/123?x=1", undefined)).toBe("maps.example.com");
  });

  it("an address stays as it is", () => {
    expect(shortPlace("Main St Clinic", zoom)).toBe("Main St Clinic");
  });
});

describe("a Google Meet link in the event's account", () => {
  const meet = (url: string) => ({ url, provider: "Google Meet" });

  it("names the account by its email: the number of an account depends on the order of sign-ins", () => {
    expect(inAccount(meet("https://meet.google.com/abc-defg-hij"), "work@company.com")?.url).toBe(
      "https://meet.google.com/abc-defg-hij?authuser=work%40company.com",
    );
  });

  it("keeps the link's own parameters and replaces the account it named", () => {
    expect(inAccount(meet("https://meet.google.com/abc-defg-hij?authuser=0&hs=122"), "me@gmail.com")?.url).toBe(
      "https://meet.google.com/abc-defg-hij?authuser=me%40gmail.com&hs=122",
    );
  });

  it("leaves other services, and a call address that is not a link, as they are", () => {
    const zoom = { url: "https://us02web.zoom.us/j/123", provider: "Zoom" };
    expect(inAccount(zoom, "me@gmail.com")).toEqual(zoom);
    expect(inAccount(meet("https://"), "me@gmail.com")).toEqual(meet("https://"));
    expect(inAccount(undefined, "me@gmail.com")).toBeUndefined();
  });
});

it("the links of an example name no account: it has none", () => {
  const call = { url: "https://meet.google.com/abc-defg-hij", provider: "Google Meet" };
  expect(inAccount(call, "demo")).toEqual(call);
  expect(fileInAccount("https://docs.google.com/document/d/1AbC/edit", "demo")).toBe("https://docs.google.com/document/d/1AbC/edit");
});

describe("links in an older WebView2, without URL.parse (before Chromium 126)", () => {
  const parse = URL.parse;
  beforeEach(() => void Reflect.deleteProperty(URL, "parse"));
  afterEach(() => void (URL.parse = parse));

  it("a call and a file still open in the event's account", () => {
    expect(inAccount({ url: "https://meet.google.com/abc-defg-hij", provider: "Google Meet" }, "me@gmail.com")?.url).toBe(
      "https://meet.google.com/abc-defg-hij?authuser=me%40gmail.com",
    );
    expect(fileInAccount("https://docs.google.com/document/d/1AbC/edit", "me@gmail.com")).toBe(
      "https://docs.google.com/document/d/1AbC/edit?authuser=me%40gmail.com",
    );
    expect(fileInAccount("drive/1", "me@gmail.com")).toBe("drive/1");
  });
});

describe("a Google Drive attachment in the event's account", () => {
  it("a Docs or Drive file opens in the account named by its email", () => {
    expect(fileInAccount("https://docs.google.com/document/d/1AbC/edit", "work@company.com")).toBe(
      "https://docs.google.com/document/d/1AbC/edit?authuser=work%40company.com",
    );
    expect(fileInAccount("https://drive.google.com/file/d/f2/view?usp=drive_web", "me@gmail.com")).toBe(
      "https://drive.google.com/file/d/f2/view?usp=drive_web&authuser=me%40gmail.com",
    );
  });

  it("replaces the account the link already named", () => {
    expect(fileInAccount("https://docs.google.com/spreadsheets/d/s1/edit?authuser=1", "me@gmail.com")).toBe(
      "https://docs.google.com/spreadsheets/d/s1/edit?authuser=me%40gmail.com",
    );
  });

  it("drops the account number the link's author had in its path: only the email names the account", () => {
    expect(fileInAccount("https://drive.google.com/drive/u/1/folders/F1", "me@gmail.com")).toBe(
      "https://drive.google.com/drive/folders/F1?authuser=me%40gmail.com",
    );
    expect(fileInAccount("https://docs.google.com/document/u/0/d/1AbC/edit", "me@gmail.com")).toBe(
      "https://docs.google.com/document/d/1AbC/edit?authuser=me%40gmail.com",
    );
    expect(fileInAccount("https://drive.google.com/u/12/uc?id=f3", "me@gmail.com")).toBe(
      "https://drive.google.com/uc?id=f3&authuser=me%40gmail.com",
    );
    expect(fileInAccount("https://drive.google.com/drive/folders/u/1/x", "me@gmail.com")).toBe(
      "https://drive.google.com/drive/folders/u/1/x?authuser=me%40gmail.com",
    );
  });

  it("keeps the sheet the link points to, and an email with a plus", () => {
    expect(fileInAccount("https://docs.google.com/spreadsheets/d/s1/edit#gid=0", "me+work@gmail.com")).toBe(
      "https://docs.google.com/spreadsheets/d/s1/edit?authuser=me%2Bwork%40gmail.com#gid=0",
    );
  });

  it("leaves a file of another service, and an address that is not a link, as they are", () => {
    expect(fileInAccount("https://www.dropbox.com/s/abc/plan.pdf", "me@gmail.com")).toBe("https://www.dropbox.com/s/abc/plan.pdf");
    expect(fileInAccount("https://docs.google.com.evil.example/d/1", "me@gmail.com")).toBe("https://docs.google.com.evil.example/d/1");
    expect(fileInAccount("drive/1", "me@gmail.com")).toBe("drive/1");
  });
});

describe("the Google Calendar page of an event in the event's account", () => {
  it("opens in the account named by its email, at both addresses Google gives", () => {
    expect(eventPageInAccount("https://www.google.com/calendar/event?eid=YWJj", "work@company.com")).toBe(
      "https://www.google.com/calendar/event?eid=YWJj&authuser=work%40company.com",
    );
    expect(eventPageInAccount("https://calendar.google.com/calendar/event?eid=YWJj&ctz=Europe/Warsaw", "me+work@gmail.com")).toBe(
      "https://calendar.google.com/calendar/event?eid=YWJj&ctz=Europe%2FWarsaw&authuser=me%2Bwork%40gmail.com",
    );
  });

  it("replaces the account the link already named", () => {
    expect(eventPageInAccount("https://www.google.com/calendar/event?authuser=1&eid=YWJj", "me@gmail.com")).toBe(
      "https://www.google.com/calendar/event?authuser=me%40gmail.com&eid=YWJj",
    );
  });

  it("leaves a page of another site or service, and an address that is not a link, as they are", () => {
    for (const link of [
      "https://calendar.google.com.evil.example/calendar/event?eid=YWJj",
      "https://example.com/calendar/event?eid=YWJj",
      "https://www.google.com/maps/search/?api=1&query=a%20b",
      "https://www.google.com/url?q=/calendar/event",
      "calendar/event?eid=YWJj",
      "",
    ]) {
      expect(eventPageInAccount(link, "me@gmail.com")).toBe(link);
    }
  });
});
