// Quick add as a person uses it, in the widget and in its own window, and what Google gets from it
import { fireEvent, screen } from "@testing-library/react";
import { calendarRef } from "@/shared/api/ref";
import type { AppError } from "@/shared/api/types";
import { localTimeZone } from "@/shared/lib/date";

export const quickLine = () => screen.getByRole("textbox", { name: "Quick add an event" }) as HTMLInputElement;

export const addQuickly = (text = "tomorrow 7pm gym"): void => {
  fireEvent.change(quickLine(), { target: { value: text } });
  fireEvent.keyDown(quickLine(), { key: "Enter" });
};

type Asked = [account: string, method: string, path: string, query?: object, body?: { summary: string; start: object; end: object }];

/** Google makes the event it is asked for */
export const created = async (...[, , , , body]: Asked) => body;

/** the events Google was asked to make: the calendar, the title and the times */
export const addedIn = (requests: unknown[][]) =>
  (requests as Asked[]).filter(([, method]) => method === "POST").map(([account, , path, , body]) => {
    const [, googleId] = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(path) as RegExpExecArray;
    return [calendarRef(account, decodeURIComponent(googleId)), body?.summary, body?.start, body?.end];
  });

/** what addedIn has of an event of one hour */
export const hourFrom = (start: Date) =>
  [0, 1].map((hours) => ({ dateTime: new Date(+start + hours * 3_600_000).toISOString(), timeZone: localTimeZone(), date: null }));

/** what Google answers, and how often the calendar is to be read again: an event that was refused is surely not there */
export const FAILURES: [string, AppError, number][] = [
  ["was refused", { kind: "google", status: 403, message: "not allowed" }, 0],
  ["may be in Google", { kind: "network", message: "offline" }, 1],
];
