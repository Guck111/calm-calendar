export type ListedCalendar = { id: string; summary?: string; primary?: boolean; accessRole?: string };

export const TEAM_CALENDAR = /^Calm test team(?: (\d+))?$/;

const numberOf = (calendar: ListedCalendar): number => Number(TEAM_CALENDAR.exec(calendar.summary ?? "")?.[1] ?? -1);

export const teamCalendarOf = (items: ListedCalendar[]): string | undefined =>
  items
    .filter((c) => c.accessRole === "owner" && TEAM_CALENDAR.test(c.summary ?? ""))
    .sort((a, b) => numberOf(a) - numberOf(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0]?.id;
