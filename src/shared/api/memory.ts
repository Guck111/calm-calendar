import { addCalendarDays, addDays, fromDateKey, localTimeZone, startOfDay, toDateKey } from "../lib/date";
import { occurrences, parseRecurrence, utcStamp } from "../lib/rrule";
import { fromZonedParts, wallClock } from "../lib/tz";

type Json = Record<string, unknown>;
type Lists = Record<string, Json[]>;

export const openTask = (id: string, title: string, position: number, more: Json = {}): Json => ({
  id,
  title,
  status: "needsAction",
  position: String(position).padStart(20, "0"),
  ...more,
});
const firstPosition = (seq: number) => "-" + String(Number.MAX_SAFE_INTEGER - seq).padStart(16, "0");

export const memoryTasks = (tasks: Lists, taskLists: Lists, next: () => number, account: string, method: string, path: string, q: Record<string, string>, body?: Json): unknown => {
  if (path === "/tasks/v1/users/@me/lists") return { items: taskLists[account] ?? [] };
  const m = path.match(/^\/tasks\/v1\/lists\/([^/]+)\/tasks(?:\/([^/]+))?(\/move)?$/);
  const listId = m ? decodeURIComponent(m[1]) : "";
  if (!m || !(taskLists[account] ?? []).some((l) => l.id === listId)) throw { kind: "google", message: "404: Not Found" };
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
  if (index < 0) throw { kind: "google", message: "404: Not Found" };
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

type Time = { demoTime?: string; timeZone?: string | null; dateTime?: string | null; date?: string | null };
const time = (t: Time) => t.date ? fromDateKey(t.date) : new Date(String(t.dateTime));
export const startOf = (e: Json) => time(e.start as Time);
export const endOf = (e: Json) => time(e.end as Time);
const isSeries = (e: Json) => Array.isArray(e.recurrence) && e.recurrence.length > 0;

// Series are stored as in Google: a master event with a rule, and changed and deleted occurrences as
// separate records with recurringEventId. Occurrences are expanded on read.
const expand = (master: Json, before?: Date): Json[] => {
  const start = startOf(master);
  const allDay = Boolean((master.start as Time).date);
  const { timeZone: zone, demoTime } = master.start as Time;
  const clock = zone ? wallClock(start, zone) : start;
  if (zone && demoTime) {
    const [hour, minute] = demoTime.split(":").map(Number);
    clock.setUTCHours(hour, minute);
  }
  const lines = master.recurrence as string[];
  const { rule } = parseRecurrence(lines, clock, zone ?? undefined);
  const utcEnd = /[:;]UNTIL=(\d{8}T\d{6}Z)(?:;|$)/i.exec(lines.find((line) => /^RRULE:/i.test(line)) ?? "")?.[1];
  const until = zone && before ? addCalendarDays(wallClock(before, zone), 1) : before;
  const dates = rule
    ? occurrences(rule, zone ? startOfDay(clock) : start, until ?? new Date(8.64e15), before ? Infinity : undefined)
    : [start];
  const days = Math.round((endOf(master).getTime() - start.getTime()) / 86_400_000);
  const duration = endOf(master).getTime() - start.getTime();
  const { recurrence: _, ...rest } = master;
  const t = (d: Date, timeZone = zone) => allDay ? { date: toDateKey(d) } : { dateTime: d.toISOString(), timeZone };
  return dates.map((day, i) => {
    const at = zone
      ? fromZonedParts(day.getFullYear(), day.getMonth() + 1, day.getDate(), clock.getHours(), clock.getMinutes(), clock.getSeconds(), zone, i ? undefined : +start)
      : day;
    return {
      ...rest,
      id: `${master.id}_${allDay ? toDateKey(at).replaceAll("-", "") : utcStamp(at)}`,
      recurringEventId: master.id,
      originalStartTime: t(at),
      start: t(at),
      end: t(allDay ? addDays(at, days) : new Date(at.getTime() + duration), (master.end as Time).timeZone ?? zone),
    };
  }).filter((e) => !utcEnd || utcStamp(startOf(e)) <= utcEnd);
};

/** calendar events with expanded series, including deleted occurrences */
export const flatten = (list: Json[], before?: Date): Json[] => {
  const changed = new Map(list.filter((e) => e.recurringEventId).map((e) => [e.id, e]));
  return list.flatMap((e) => {
    if (e.recurringEventId) return [];
    if (!isSeries(e)) return [e];
    let until = before;
    for (const exception of changed.values()) {
      if (!before || exception.recurringEventId !== e.id || startOf(exception) >= before) continue;
      const original = time(exception.originalStartTime as Time);
      if (original >= (until ?? before)) until = new Date(+original + 1);
    }
    return expand(e, until).map((i) => changed.get(i.id) ?? i).filter((i) => !before || startOf(i) < before);
  });
};

// An unchanged instance exists only in its master. Its id ends in a local date or a UTC timestamp.
const instanceById = (list: Json[], id: string) => {
  const match = /^(.+)_(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(id);
  if (!match) return;
  const [, parent, year, month, day, hour, minute, second] = match;
  const master = list.find((e) => e.id === parent && isSeries(e));
  if (!master) return;
  const at = hour ? Date.UTC(+year, +month - 1, +day, +hour, +minute, +second) : +new Date(+year, +month - 1, +day);
  return expand(master, new Date(at + 1)).find((e) => e.id === id);
};

type Properties = Record<string, Record<string, string | null>>;

/** Like Google's PATCH, hidden properties merge by scope and key: a patched private property keeps the others,
 *  and one patched to null is taken off */
const mergedProperties = (current: Json, body?: Json): Json => {
  const patch = body?.extendedProperties as Properties | undefined;
  if (!patch) return {};
  const was = (current.extendedProperties ?? {}) as Properties;
  const kept = (props: Record<string, string | null>) => Object.fromEntries(Object.entries(props).filter(([, v]) => v !== null));
  const scopes = Object.entries(patch).map(([scope, props]) => [scope, kept({ ...was[scope], ...props })]);
  return { extendedProperties: { ...was, ...Object.fromEntries(scopes) } };
};

export const memoryEvents = (
  events: Lists, calId: string, m: RegExpMatchArray, nextId: () => string,
  method: string, q: Record<string, string>, body?: Json,
): unknown => {
  const list = (events[calId] ??= []);
  const id = m[2] && decodeURIComponent(m[2]);
  const byStart = (a: Json, b: Json) => startOf(a).getTime() - startOf(b).getTime();

  if (method === "GET" && !id) {
    if (q.iCalUID) {
      return { items: list.filter((e) => e.iCalUID === q.iCalUID && (q.showDeleted === "true" || e.status !== "cancelled")) };
    }
    const items = flatten(list, new Date(q.timeMax)).filter((e) => {
      const text = !q.q || [e.summary, e.location, e.description].some((value) => String(value ?? "").toLowerCase().includes(q.q.toLowerCase()));
      return text && e.status !== "cancelled" && startOf(e) < new Date(q.timeMax) && endOf(e) > new Date(q.timeMin);
    });
    // like Google: the event list includes the calendar time zone
    return { items: items.sort(byStart), timeZone: localTimeZone() };
  }
  if (method === "POST" && !id) {
    if (list.some((e) => e.id === body?.id)) throw { kind: "google", message: "409: The requested identifier already exists." };
    const id = body?.id ?? nextId();
    const created = { id, iCalUID: id, ...body };
    list.push(created);
    return created;
  }
  const index = list.findIndex((e) => e.id === id);
  if (m[3] === "/instances") {
    if (index === -1) throw { kind: "google", message: "mock: series not found" };
    const series = [list[index], ...list.filter((e) => e.recurringEventId === id)];
    const before = q.timeMax ? new Date(q.timeMax) : undefined;
    if (q.showDeleted === "true") {
      const changed = new Map(series.map((e) => [e.id, e]));
      return { items: flatten([list[index]], before).map((e) => changed.get(e.id) ?? e) };
    }
    return { items: flatten(series, before).filter((e) => e.status !== "cancelled") };
  }
  const instance = index === -1 ? instanceById(list, id) : undefined;
  if (index === -1 && !instance) throw { kind: "google", message: method === "DELETE" ? "410: Gone" : "404: Not Found" };
  if (method === "GET") return list[index] ?? instance;
  if (m[3] === "/move") {
    const [moved] = list.splice(index, 1);
    (events[q.destination] ??= []).push(moved);
    return moved;
  }
  // invitation response: Google changes only the responses of the listed guests, the rest of the list stays
  if (method === "PATCH" && body?.attendeesOmitted) {
    const current = list[index] ?? instance;
    const answers = new Map((body.attendees as { email: string; responseStatus: string }[]).map((a) => [a.email, a.responseStatus]));
    const attendees = ((current?.attendees as { email: string }[] | undefined) ?? []).map((a) =>
      answers.has(a.email) ? { ...a, responseStatus: answers.get(a.email) } : a,
    );
    const { attendeesOmitted: _, attendees: __, ...rest } = body;
    body = { ...rest, attendees };
  }
  if (method === "PATCH") {
    const current = list[index] ?? instance;
    const next = { ...current, ...body, ...mergedProperties(current, body) };
    if (instance) list.push(next);
    else list[index] = next;
    return next;
  }
  if (method === "DELETE") {
    if (instance) list.push({ ...instance, status: "cancelled" });
    else if (list[index].recurringEventId) list[index] = { ...list[index], status: "cancelled" };
    else {
      list.splice(index, 1);
      // the series' changed occurrences go away together with it
      events[calId] = list.filter((e) => e.recurringEventId !== id);
    }
    return null;
  }
  throw { kind: "other", message: `mock: ${method}` };
};
