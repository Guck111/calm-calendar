import { addCalendarDays, addDays, fromDateKey, localTimeZone, startOfDay, toDateKey } from "@/shared/lib/date";
import { excludedTimes, occurrences, parseRecurrence, rdateInstants, utcStamp } from "@/shared/lib/rrule";
import { fromZonedParts, wallClock } from "@/shared/lib/tz";

type Json = Record<string, unknown>;
type Lists = Record<string, Json[]>;

const notFound = () => ({ kind: "google", message: "404: Not Found" });

export const openTask = (id: string, title: string | undefined, position: number, more: Json = {}): Json => ({
  id,
  title,
  status: "needsAction",
  position: String(position).padStart(20, "0"),
  ...more,
});
const firstPosition = (seq: number) => `-${Number.MAX_SAFE_INTEGER - seq}`;

export const memoryTasks = (tasks: Lists, taskLists: Lists, next: () => number, account: string, method: string, path: string, q: Record<string, string>, body?: Json): unknown => {
  if (path === "/tasks/v1/users/@me/lists") return { items: taskLists[account] ?? [] };
  const m = path.match(/^\/tasks\/v1\/lists\/([^/]+)\/tasks(?:\/([^/]+))?(\/move)?$/);
  if (!m) throw notFound();
  const listId = decodeURIComponent(m[1]);
  if (!taskLists[account]?.some((l) => l.id === listId)) throw notFound();
  const list = (tasks[listId] ??= []);
  const id = m[2] ? decodeURIComponent(m[2]) : undefined;
  if (!id && method === "GET") {
    const min = q.completedMin ? new Date(q.completedMin).getTime() : 0;
    return {
      items: list.filter((t) =>
        t.status === "completed"
          ? q.showCompleted !== "false" && (q.showHidden === "true" || !t.hidden) && new Date(String(t.completed)).getTime() >= min
          : true,
      ),
    };
  }
  if (!id && method === "POST") {
    // a new task goes first in its list, a new subtask first under its task, as in Google
    const seq = next();
    const created = { ...openTask(`t${seq}`, "", 0), ...body, ...(q.parent ? { parent: q.parent } : {}), position: firstPosition(seq) };
    list.unshift(created);
    return created;
  }
  const index = list.findIndex((t) => t.id === id);
  if (index < 0) throw notFound();
  if (m[3] && method === "POST") {
    const { parent: _old, ...rest } = list[index];
    const after = list.find((t) => t.id === q.previous);
    const position = (after?.position ?? "") + firstPosition(next());
    list[index] = { ...rest, ...(q.parent ? { parent: q.parent } : {}), position };
    return list[index];
  }
  if (method === "PATCH") {
    const next: Json = { ...list[index], ...body };
    for (const key of Object.keys(next)) if (next[key] === null) delete next[key];
    if (next.status === "completed") next.completed ??= new Date().toISOString();
    list[index] = next;
    return next;
  }
  if (method === "DELETE") {
    tasks[listId] = list.filter((t) => t.id !== id && t.parent !== id);
    return null;
  }
  throw { kind: "other", message: `mock: ${method}` };
};

type Time = { timeZone?: string | null; dateTime?: string | null; date?: string | null };
const time = (t: Time) => t.date ? fromDateKey(t.date) : new Date(String(t.dateTime));
export const startOf = (e: Json) => time(e.start as Time);
export const endOf = (e: Json) => time(e.end as Time);
const isSeries = (e: Json) => Array.isArray(e.recurrence) && e.recurrence.length > 0;

// Series are stored as in Google: a master event with a rule, and changed and deleted occurrences as
// separate records with recurringEventId. Occurrences are expanded on read.
const expand = (master: Json, before?: Date): Json[] => {
  const start = startOf(master);
  const allDay = Boolean((master.start as Time).date);
  const zone = (master.start as Time).timeZone ?? undefined;
  const clock = zone ? wallClock(start, zone) : start;
  const lines = master.recurrence as string[];
  const { rule } = parseRecurrence(lines, clock, zone);
  const utcEnd = lines.map((line) => /UNTIL=(\d{8}T\d{6}Z)/i.exec(line)?.[1]).find(Boolean);
  const excluded = new Set(excludedTimes(lines, zone).map((day) => +time(day)));
  const until = zone && before ? addCalendarDays(wallClock(before, zone), 1) : before;
  const dates = rule
    ? occurrences(rule, zone ? startOfDay(clock) : start, until ?? new Date(start.getFullYear() + 100, 0, 1), before ? Infinity : undefined)
    : [clock];
  const days = Math.round((endOf(master).getTime() - start.getTime()) / 86_400_000);
  const duration = endOf(master).getTime() - start.getTime();
  const { recurrence: _, ...rest } = master;
  const t = (d: Date, timeZone = zone) => allDay ? { date: toDateKey(d) } : { dateTime: d.toISOString(), timeZone };
  const starts = dates.map((day, i) => zone
    ? fromZonedParts(day.getFullYear(), day.getMonth() + 1, day.getDate(), clock.getHours(), clock.getMinutes(), clock.getSeconds(), zone, i ? undefined : +start)
    : day);
  const inRule = starts.filter((at) => !utcEnd || utcStamp(at) <= utcEnd);
  const all = new Set([...inRule, ...rdateInstants(lines, zone)].map(Number));
  return [...all].sort((a, b) => a - b).map((time) => {
    const at = new Date(time);
    return {
      ...rest,
      id: `${master.id}_${allDay ? toDateKey(at).replaceAll("-", "") : utcStamp(at)}`,
      recurringEventId: master.id,
      originalStartTime: t(at),
      start: t(at),
      end: t(allDay ? addDays(at, days) : new Date(at.getTime() + duration), (master.end as Time).timeZone ?? zone),
    };
  }).filter((e) => !excluded.has(+startOf(e)));
};

/** calendar events with expanded series, including deleted occurrences */
export const flatten = (list: Json[], before?: Date): Json[] => {
  const changed = new Map(list.filter((e) => e.recurringEventId).map((e) => [e.id, e]));
  // a later occurrence moved to before the limit is found by its original time
  const originals = [...changed.values()].map((e) => +time(e.originalStartTime as Time) + 1);
  const reach = before && new Date(Math.max(+before, ...originals));
  return list.flatMap((e) => {
    if (e.recurringEventId) return [];
    if (!isSeries(e)) return [e];
    return expand(e, reach).map((i) => changed.get(i.id) ?? i).filter((i) => !before || startOf(i) < before);
  });
};

// An unchanged instance exists only in its master. Its id ends in a local date or a UTC timestamp.
const instanceById = (list: Json[], id: string) => {
  const match = /(.+)_(\d{4})(\d{2})(\d{2})/.exec(id);
  if (!match) return;
  const [, parent, year, month, day] = match;
  const master = list.find((e) => e.id === parent && isSeries(e));
  if (!master) return;
  return expand(master, addDays(fromDateKey(`${year}-${month}-${day}`), 2)).find((e) => e.id === id);
};

type Properties = Record<string, Record<string, string | null>>;

/** Like Google's PATCH, hidden properties merge by scope and key: a patched private property keeps the others,
 *  and one patched to null is taken off */
const mergedProperties = (current: Json, body: Json): Json => {
  const patch = body.extendedProperties as Properties | undefined;
  if (!patch) return {};
  const was = (current.extendedProperties ?? {}) as Properties;
  const kept = (props: Record<string, string | null>) => Object.fromEntries(Object.entries(props).filter(([, v]) => v !== null));
  const scopes = Object.entries(patch).map(([scope, props]) => [scope, kept({ ...was[scope], ...props })]);
  return { extendedProperties: { ...was, ...Object.fromEntries(scopes) } };
};

/** An answer to an invitation: Google changes only the answers of the listed guests, the rest of the list stays */
const withAnswers = (current: Json, body: Json): Json => {
  const { attendeesOmitted, ...rest } = body;
  if (!attendeesOmitted) return body;
  const answers = new Map((body.attendees as { email: string; responseStatus: string }[]).map((a) => [a.email, a.responseStatus]));
  const guests = (current.attendees ?? []) as { email: string }[];
  return { ...rest, attendees: guests.map((a) => (answers.has(a.email) ? { ...a, responseStatus: answers.get(a.email) } : a)) };
};

/** Google gives a series moved to another time new days, without the changes of single ones (checked live). A day the
 *  series no longer has goes too */
const daysGone = (was: Json, now: Json) => {
  const moved = +startOf(was) !== +startOf(now);
  return (day: Json): boolean => day.recurringEventId === now.id && (moved || !instanceById([now], String(day.id)));
};

/** A changed day keeps its time and what was changed on it: the rest follows its series */
const followingSeries = (day: Json, was: Json, now: Json): Json => {
  const follows = (key: string) => key !== "start" && key !== "end" && JSON.stringify(day[key]) === JSON.stringify(was[key]);
  return { ...day, ...Object.fromEntries(Object.entries(now).filter(([key]) => follows(key))) };
};

export const memoryEvents = (
  events: Lists, calId: string, m: RegExpMatchArray, nextId: () => string,
  method: string, q: Record<string, string>, body: Json = {},
): unknown => {
  const list = (events[calId] ??= []);
  const id = m[2] && decodeURIComponent(m[2]);
  const byStart = (a: Json, b: Json) => startOf(a).getTime() - startOf(b).getTime();

  if (method === "GET" && !id) {
    if (q.iCalUID) {
      return { items: list.filter((e) => e.iCalUID === q.iCalUID && (q.showDeleted === "true" || e.status !== "cancelled")) };
    }
    const items = flatten(list, new Date(q.timeMax)).filter((e) => {
      const text = !q.q || [e.summary, e.location, e.description].join("\n").toLowerCase().includes(q.q.toLowerCase());
      return text && e.status !== "cancelled" && startOf(e) < new Date(q.timeMax) && endOf(e) > new Date(q.timeMin);
    });
    // like Google: the event list includes the calendar time zone
    return { items: items.sort(byStart), timeZone: localTimeZone() };
  }
  if (method === "POST" && !id) {
    if (list.some((e) => e.id === body.id)) throw { kind: "google", message: "409: The requested identifier already exists." };
    const id = body.id ?? nextId();
    const created = { id, iCalUID: id, ...body };
    list.push(created);
    return created;
  }
  const index = list.findIndex((e) => e.id === id);
  if (m[3] === "/instances") {
    if (index === -1) throw notFound();
    const series = [list[index], ...list.filter((e) => e.recurringEventId === id)];
    const before = q.timeMax ? new Date(q.timeMax) : undefined;
    if (q.showDeleted === "true") {
      const changed = new Map(series.map((e) => [e.id, e]));
      return { items: flatten([list[index]], before).map((e) => changed.get(e.id) ?? e) };
    }
    return { items: flatten(series, before).filter((e) => e.status !== "cancelled") };
  }
  const current = index === -1 ? instanceById(list, id) : list[index];
  if (!current) throw method === "DELETE" ? { kind: "google", message: "410: Gone" } : notFound();
  if (method === "GET") return current;
  if (m[3] === "/move") {
    // seen live: the event gets the reminders of its new calendar, and the answer is of the one it left, as if deleted
    const [{ reminders: _, ...moved }] = list.splice(index, 1);
    (events[q.destination] ??= []).push(moved);
    return { ...current, status: "cancelled" };
  }
  if (method === "PATCH") {
    const next = { ...current, ...withAnswers(current, body), ...mergedProperties(current, body) };
    if (index === -1) list.push(next);
    else {
      const gone = daysGone(current, next);
      events[calId] = list
        .map((e) => (e === current ? next : e.recurringEventId === id ? followingSeries(e, current, next) : e))
        .filter((e) => !gone(e));
    }
    return next;
  }
  if (method === "DELETE") {
    if (index === -1) list.push({ ...current, status: "cancelled" });
    else if (current.recurringEventId) list[index] = { ...current, status: "cancelled" };
    else {
      list.splice(index, 1);
      // the series' changed occurrences go away together with it
      events[calId] = list.filter((e) => e.recurringEventId !== id);
    }
    return null;
  }
  throw { kind: "other", message: `mock: ${method}` };
};
