// Quick add as a person uses it, in the widget and in its own window, and what Google gets from it
import { fireEvent, screen } from "@testing-library/react";
import { addAsked } from "@/shared/api/add-through-main";
import { saveEvent } from "@/shared/api/event-save";
import { calendarRef } from "@/shared/api/ref";
import type { AppError } from "@/shared/api/types";
import { localTimeZone } from "@/shared/lib/date";

export const quickLine = () => screen.getByRole("textbox", { name: "Quick add an event" }) as HTMLInputElement;

export const addQuickly = (): void => {
  fireEvent.change(quickLine(), { target: { value: "tomorrow 7pm gym" } });
  fireEvent.keyDown(quickLine(), { key: "Enter" });
};

/** The main window beside the small one: it adds what it is asked for and answers, by the same messages */
export const besideMain = (listeners: Map<string, (payload?: unknown) => void>) => (name: string, payload?: unknown): void => {
  const sent = JSON.parse(JSON.stringify(payload ?? null)) as unknown;
  if (name === "event-asked") void addAsked(sent as Parameters<typeof addAsked>[0], (draft) => saveEvent(draft));
  if (name === "event-told") listeners.get(name)?.(sent);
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

/** what Google answers, and what the line then says */
export const FAILURES: [string, AppError, string][] = [
  ["was refused", { kind: "google", status: 403, message: "not allowed" }, "not allowed"],
  ["may be in Google", { kind: "network", message: "offline" }, "offline. The event may have been added: look in the calendar before you try again"],
];
