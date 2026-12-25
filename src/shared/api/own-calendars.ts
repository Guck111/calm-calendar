// The calendars each account has of its own, the ones hidden in the app too: where the meetings it organizes are changed.
import { current } from "./active-account";
import { calendarRef, splitRef } from "./ref";

/** by account; an account that does not answer keeps the ones known from before */
const known = new Map<string, string[]>();

export const noteOwnCalendars = (account: string, calendarIds: string[]): void => void known.set(account, calendarIds);

/** the calendars of accounts no longer in the app */
export const forgetCalendarsOfOthers = (accounts: string[]): void => {
  for (const account of known.keys()) if (!accounts.includes(account)) known.delete(account);
};

/** The calendar of an account of the app that organizes a meeting. Its email is the id of the calendar, and that of an
 *  account's main calendar is the email of the account: known before the account has answered
 *  https://developers.google.com/workspace/calendar/api/concepts/events-calendars */
export const ownCalendarOf = (organizer: string): string | undefined => {
  const isIt = (email: string) => email.toLowerCase() === organizer.toLowerCase();
  const account = current?.accounts.find(({ email }) => isIt(email))?.email;
  return [...known.values()].flat().find((id) => isIt(splitRef(id).googleId)) ?? (account && calendarRef(account, account));
};
