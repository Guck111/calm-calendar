// Replacement of Rust commands for developing the UI in a regular browser (npm run dev without Tauri).
// Not included in the app build: loaded dynamically, only when there is no Tauri.
import { lang } from "../i18n";
import { copyText } from "../lib/clipboard";
import { readJson } from "../lib/storage";
import type { Feature } from "./types";
import { addDays, localTimeZone, startOfDay, startOfWeek, toDateKey } from "../lib/date";
import { occurrences, parseRecurrence, utcStamp } from "../lib/rrule";

type Json = Record<string, unknown>;

const week = startOfWeek(new Date());
const at = (day: number, h: number, m = 0) => {
  const d = addDays(week, day);
  d.setHours(h, m);
  return d.toISOString();
};

// series start on Monday two weeks ago: there are past occurrences and the first one for "the whole series"
const monday = addDays(startOfDay(new Date()), -((new Date().getDay() + 6) % 7) - 14);
const series = (day: number, h: number, m = 0) => {
  const d = addDays(monday, day);
  d.setHours(h, m);
  return d.toISOString();
};
const WEEKDAYS_RULE = "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
/** second Tuesday of the month before last */
const secondTuesday = (h: number) => {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - 2, 1);
  return new Date(first.getFullYear(), first.getMonth(), 8 + ((2 - first.getDay() + 7) % 7), h).toISOString();
};

const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const MEET = "https://meet.google.com/abc-defg-hij";
const ZOOM = "https://us02web.zoom.us/j/81234567890?pwd=calm";

// two accounts: personal and work; the "work" calendar lives in the work one, the rest in the personal one
const ME = "me@example.com";
const WORK = "work@example.com";
let accounts = [ME, WORK];
const FEATURES: Feature[] = ["tasks", "drive", "freebusy"];
/** Optional Google permissions of the mock accounts: all by default; localStorage "calm.mockFeatures" starts
 *  with fewer (tests of "Give access"). A sign-in gives all of them */
let features: Feature[] = readJson<Feature[]>("calm.mockFeatures", FEATURES);
const needs = (path: string): Feature | null =>
  path.startsWith("/tasks/v1/")
    ? "tasks"
    : path.startsWith("/drive/v3/files/")
      ? "drive"
      : path === "/calendar/v3/freeBusy"
        ? "freebusy"
        : null;
const ownerOf = (calendarId: string) => (calendarId === "work" ? WORK : ME);
let seq = 100;

// reminders set on the event itself: an hour and a day before; an all-day event the day before at 9:00
const OWN_REMINDERS = { useDefault: false, overrides: [{ method: "popup", minutes: 60 }, { method: "popup", minutes: 1440 }] };
const DAY_BEFORE_AT_9 = { useDefault: false, overrides: [{ method: "popup", minutes: 900 }] };

// Russian data is for development, English is also for website and Store screenshots
const ruCalendars = [
  { id: "me@example.com", summary: "Личное", backgroundColor: "#4f8ef7", accessRole: "owner", primary: true, selected: true, defaultReminders: [{ method: "popup", minutes: 10 }] },
  { id: "work", summary: "Работа", backgroundColor: "#e8a33d", accessRole: "owner", dataOwner: WORK, selected: true },
  { id: "sport", summary: "Спорт", backgroundColor: "#3fb27f", accessRole: "writer", selected: true },
  { id: "pl#holiday", summary: "Праздники в Польше", backgroundColor: "#b07be8", accessRole: "reader", selected: true },
];

const ruEvents = (): Record<string, Json[]> => ({
  "me@example.com": [
    { id: "e1", summary: "Урок английского", start: { dateTime: at(2, 19) }, end: { dateTime: at(2, 19, 50) } },
    { id: "e2", summary: "День рождения", start: { date: toDateKey(addDays(week, 5)) }, end: { date: toDateKey(addDays(week, 6)) }, reminders: DAY_BEFORE_AT_9 },
    { id: "e3", summary: "Польский", start: { dateTime: at(5, 14, 30) }, end: { dateTime: at(5, 16, 30) }, location: "Гдыня", extendedProperties: { private: { calmTravelMinutes: "45" } } },
    // during working hours from the work account: an overlap
    { id: "e4", summary: "Стоматолог", start: { dateTime: at(3, 16) }, end: { dateTime: at(3, 17) }, reminders: OWN_REMINDERS },
    // both accounts were invited: one meeting on screen
    { id: "e5", iCalUID: "demo-both@example.com", summary: "Встреча выпускников", start: { dateTime: at(4, 18) }, end: { dateTime: at(4, 19) } },
  ],
  work: ([
    {
      id: "w",
      summary: "Работа",
      recurrence: [WEEKDAYS_RULE],
      start: { dateTime: series(0, 12) },
      end: { dateTime: series(0, 18) },
    },
  ] as Json[]).concat([
    { id: "w12", iCalUID: "demo-both@example.com", summary: "Встреча выпускников", start: { dateTime: at(4, 18) }, end: { dateTime: at(4, 19) } },
    {
      id: "w9",
      summary: "Созвон с командой",
      start: { dateTime: at(1, 14) },
      end: { dateTime: at(1, 15) },
      hangoutLink: MEET,
      organizer: { email: WORK, self: true },
      attendees: [
        { email: WORK, self: true, organizer: true, responseStatus: "accepted" },
        { email: "anna@example.com", displayName: "Анна", responseStatus: "accepted" },
        { email: "oleg@example.com", responseStatus: "declined" },
        { email: "ivan@example.com", responseStatus: "needsAction" },
      ],
    },
    // starts in 10 minutes: the widget shows the "Join" button
    { id: "w10", summary: "Планёрка", start: { dateTime: soon(10) }, end: { dateTime: soon(40) }, location: ZOOM },
    // created in the New York time zone: the form shows the time there and "in your time"
    {
      id: "w11",
      summary: "Созвон с Нью-Йорком",
      start: { dateTime: at(4, 17), timeZone: "America/New_York" },
      end: { dateTime: at(4, 18), timeZone: "America/New_York" },
      hangoutLink: MEET,
    },
  ]),
  sport: [
    {
      id: "s",
      summary: "Муай-тай",
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=TU,TH,SA"],
      start: { dateTime: series(1, 8) },
      end: { dateTime: series(1, 10) },
    },
    // every month on the second Tuesday, 10 times
    {
      id: "m",
      summary: "Уборка",
      recurrence: [`RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=10`],
      start: { dateTime: secondTuesday(19) },
      end: { dateTime: secondTuesday(20) },
    },
  ],
  "pl#holiday": [
    { id: "h1", summary: "Праздник", start: { date: toDateKey(addDays(startOfDay(new Date()), 9)) }, end: { date: toDateKey(addDays(startOfDay(new Date()), 10)) } },
  ],
});

const enCalendars = [
  { id: "me@example.com", summary: "Personal", backgroundColor: "#4f8ef7", accessRole: "owner", primary: true, selected: true, defaultReminders: [{ method: "popup", minutes: 10 }] },
  { id: "work", summary: "Work", backgroundColor: "#e8a33d", accessRole: "owner", dataOwner: WORK, selected: true },
  { id: "fitness", summary: "Fitness", backgroundColor: "#3fb27f", accessRole: "owner", dataOwner: ME, selected: true },
  { id: "family", summary: "Family", backgroundColor: "#b07be8", accessRole: "writer", selected: true },
];

type Plan = [day: number, title: string, from: [number, number], to: [number, number], extra?: Json];
const timed = (prefix: string, plan: Plan[]): Json[] =>
  plan.map(([day, summary, [h1, m1], [h2, m2], extra], i) => ({
    id: `${prefix}${i}`,
    summary,
    start: { dateTime: at(day, h1, m1) },
    end: { dateTime: at(day, h2, m2) },
    ...extra,
  }));

// the week counts from the region's first day of week: for en-US 0 is Sunday
const enEvents = (): Record<string, Json[]> => ({
  "me@example.com": timed("p", [
    [0, "Brunch with Anna", [11, 0], [12, 30], { location: "Blue Door Cafe" }],
    [2, "Dentist", [16, 0], [16, 45], { location: "Main St Clinic", reminders: OWN_REMINDERS }],
    [3, "Spanish class", [19, 0], [19, 50]],
    [6, "Farmers market", [10, 0], [11, 0]],
  ]),
  work: [
    {
      id: "su",
      summary: "Team standup",
      recurrence: [WEEKDAYS_RULE],
      hangoutLink: MEET,
      start: { dateTime: series(0, 9, 30) },
      end: { dateTime: series(0, 9, 45) },
    },
    ...timed("w", [
      [1, "Product review", [14, 0], [15, 0]],
      [
        2,
        "Design sync",
        [11, 0],
        [12, 0],
        {
          description: `Agenda and notes in the doc. Join Zoom: ${ZOOM}`,
          attachments: [
            {
              fileUrl: "https://docs.google.com/document/d/1DesignSyncAgenda/edit",
              title: "Design sync agenda",
              mimeType: "application/vnd.google-apps.document",
              fileId: "1DesignSyncAgenda",
            },
          ],
        },
      ],
      // at the same time as Dentist in the personal account: an overlap
      [2, "Hiring panel", [15, 30], [16, 30]],
      [3, "Focus time", [13, 0], [16, 0]],
      // someone else's meeting, the work account is invited and hasn't responded yet
      [
        1,
        "Quarterly planning",
        [16, 0],
        [17, 0],
        {
          organizer: { email: "boss@example.com", displayName: "Kate" },
          attendees: [
            { email: "boss@example.com", displayName: "Kate", organizer: true, responseStatus: "accepted" },
            { email: WORK, self: true, responseStatus: "needsAction" },
            { email: "sam@example.com", displayName: "Sam", responseStatus: "tentative" },
          ],
        },
      ],
      [
        4,
        "1:1 with Sam",
        [10, 0],
        [10, 30],
        {
          conferenceData: {
            conferenceSolution: { name: "Microsoft Teams Meeting" },
            entryPoints: [{ entryPointType: "video", uri: "https://teams.microsoft.com/l/meetup-join/19%3ameeting_calm/0" }],
          },
        },
      ],
      // Zoom invitations put a long link into the location
      [5, "Sprint demo", [15, 0], [16, 0], { location: ZOOM }],
    ]),
  ],
  fitness: timed("f", [
    [1, "Yoga", [18, 30], [19, 30]],
    [4, "Morning run", [7, 0], [8, 0]],
    [6, "Hike", [13, 0], [17, 0], { location: "Cedar Ridge Trail" }],
  ]),
  family: [
    ...timed("fa", [[4, "Dinner with parents", [19, 0], [21, 0]]]),
    { id: "fb", summary: "Mom's birthday", start: { date: toDateKey(addDays(week, 4)) }, end: { date: toDateKey(addDays(week, 5)) }, reminders: DAY_BEFORE_AT_9 },
  ],
});

// mock data is Russian or English; English for other languages
const english = lang !== "ru";
const calendars = english ? enCalendars : ruCalendars;
const events: Record<string, Json[]> = english ? enEvents() : ruEvents();

// Google Tasks: two lists in the personal account, one in the work one. Days are relative to this week
// and avoid the days whose Month cell is already full of events; Google keeps a task's day as midnight UTC
const dueOn = (day: number) => `${toDateKey(addDays(week, day))}T00:00:00.000Z`;
const openTask = (id: string, title: string, position: number, more: Json = {}): Json => ({
  id,
  title,
  status: "needsAction",
  position: String(position).padStart(20, "0"),
  ...more,
});
const taskLists: Record<string, Json[]> = english
  ? { [ME]: [{ id: "mine", title: "My Tasks" }, { id: "home", title: "Home" }], [WORK]: [{ id: "office", title: "Office" }] }
  : { [ME]: [{ id: "mine", title: "Мои задачи" }, { id: "home", title: "Дом" }], [WORK]: [{ id: "office", title: "Офис" }] };
const tasks: Record<string, Json[]> = english
  ? {
      mine: [
        openTask("t1", "Book flights to Lisbon", 1, { due: dueOn(3) }),
        openTask("t2", "Renew passport", 2, { notes: "Photos are in the top drawer" }),
        openTask("t3", "Call the bank", 3, { due: dueOn(0) }),
        openTask("t4", "Plan the birthday party", 4),
        openTask("t5", "Order the cake", 1, { parent: "t4", due: dueOn(6) }),
        openTask("t6", "Send invitations", 2, { parent: "t4" }),
        { ...openTask("t7", "Pay rent", 5, { due: dueOn(0) }), status: "completed", completed: soon(-24 * 60), hidden: true },
      ],
      home: [openTask("h1", "Buy groceries", 1, { due: dueOn(5) }), openTask("h2", "Fix the kitchen tap", 2)],
      office: [openTask("w1", "Prepare the quarterly report", 1, { due: dueOn(5) }), openTask("w2", "Review pull requests", 2)],
    }
  : {
      mine: [
        openTask("t1", "Купить билеты в Лиссабон", 1, { due: dueOn(3) }),
        openTask("t2", "Продлить паспорт", 2, { notes: "Фото лежат в верхнем ящике" }),
        openTask("t3", "Позвонить в банк", 3, { due: dueOn(0) }),
        openTask("t4", "Подготовить день рождения", 4),
        openTask("t5", "Заказать торт", 1, { parent: "t4", due: dueOn(6) }),
        openTask("t6", "Разослать приглашения", 2, { parent: "t4" }),
        { ...openTask("t7", "Заплатить за квартиру", 5, { due: dueOn(0) }), status: "completed", completed: soon(-24 * 60), hidden: true },
      ],
      home: [openTask("h1", "Купить продукты", 1, { due: dueOn(5) }), openTask("h2", "Починить кран на кухне", 2)],
      office: [openTask("w1", "Подготовить квартальный отчёт", 1, { due: dueOn(5) }), openTask("w2", "Посмотреть пул-реквесты", 2)],
    };

const googleTasks = (account: string, method: string, path: string, q: Record<string, string>, body?: Json): unknown => {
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
    const created = { ...openTask(`t${++seq}`, "", 0), ...body, ...(q.parent ? { parent: q.parent } : {}), position: String(1_000_000 - seq).padStart(20, "-") };
    list.unshift(created);
    return created;
  }
  const index = list.findIndex((t) => t.id === id);
  if (index < 0) throw { kind: "google", message: "404: Not Found" };
  if (m[3] && method === "POST") {
    // right after the task named "previous"; with none, first under its parent or in the list, before new tasks too
    const { parent: _old, ...rest } = list[index];
    const after = list.find((t) => t.id === q.previous);
    const position = after ? `${after.position}0` : "".padStart(20, "-");
    const next: Json = { ...rest, ...(q.parent ? { parent: q.parent } : {}), position };
    list[index] = next;
    return next;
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

type Time = { dateTime?: string | null; date?: string | null };
const time = (t: unknown) => String((t as Time).dateTime ?? (t as Time).date);
const startOf = (e: Json) => new Date(time(e.start));
const endOf = (e: Json) => new Date(time(e.end));
const isSeries = (e: Json) => Array.isArray(e.recurrence) && e.recurrence.length > 0;

// Series are stored as in Google: a master event with a rule, and changed and deleted occurrences as
// separate records with recurringEventId. Occurrences are expanded on read.
const expand = (master: Json, before: Date): Json[] => {
  const start = startOf(master);
  const allDay = Boolean((master.start as Time).date);
  const { rule } = parseRecurrence(master.recurrence as string[], start);
  const dates = rule ? occurrences(rule, start, before) : [start];
  const days = Math.round((endOf(master).getTime() - start.getTime()) / 86_400_000);
  const duration = endOf(master).getTime() - start.getTime();
  const { recurrence: _, ...rest } = master;
  return dates.map((at) => {
    const t = (d: Date) => (allDay ? { date: toDateKey(d) } : { dateTime: d.toISOString() });
    return {
      ...rest,
      id: `${master.id}_${allDay ? toDateKey(at).replaceAll("-", "") : utcStamp(at)}`,
      recurringEventId: master.id,
      originalStartTime: t(at),
      start: t(at),
      end: t(allDay ? addDays(at, days) : new Date(at.getTime() + duration)),
    };
  });
};

/** calendar events with expanded series, including deleted occurrences */
const flatten = (list: Json[], before: Date): Json[] => {
  const changed = new Map(list.filter((e) => e.recurringEventId).map((e) => [e.id, e]));
  return list.flatMap((e) => {
    if (e.recurringEventId) return [];
    if (!isSeries(e)) return [e];
    return expand(e, before).map((i) => changed.get(i.id) ?? i);
  });
};

const FAR = new Date(2100, 0, 1);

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

/** Busy time of a person, as Google's freeBusy tells it. My own accounts are busy with their timed events;
 *  anna@example.com is busy 14:00–15:00 on weekdays; Google does not tell about people at unknown.test;
 *  everyone else is free */
const mockBusy = (id: string, from: Date, to: Date): Json => {
  if (id.endsWith("@unknown.test")) return { errors: [{ domain: "global", reason: "notFound" }], busy: [] };
  const busy: { start: string; end: string }[] = [];
  if (id === ME || id === WORK) {
    for (const c of calendars.filter((x) => ownerOf(x.id) === id)) {
      for (const e of flatten(events[c.id] ?? [], to)) {
        if (!(e.start as Time).dateTime || e.status === "cancelled" || e.transparency === "transparent") continue;
        if (endOf(e) > from && startOf(e) < to) busy.push({ start: startOf(e).toISOString(), end: endOf(e).toISOString() });
      }
    }
  } else if (id === "anna@example.com") {
    for (let d = startOfDay(from); d < to; d = addDays(d, 1)) {
      if (d.getDay() === 0 || d.getDay() === 6) continue;
      const at = (h: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).toISOString();
      busy.push({ start: at(14), end: at(15) });
    }
  }
  return { busy: busy.sort((a, b) => a.start.localeCompare(b.start)) };
};

/** Google Meet request (conferenceData.createRequest): Google creates the meeting and returns the link.
 *  Without conferenceDataVersion=1 Google silently skips the request */
const withMeet = (body: Json | undefined, q: Record<string, string>): Json | undefined => {
  const request = (body?.conferenceData as { createRequest?: unknown } | undefined)?.createRequest;
  if (!body || !request || q.conferenceDataVersion !== "1") return body;
  const code = `mock-${(seq++).toString(36).padStart(4, "a")}-xyz`.replace(/[^a-z-]/g, "q");
  const uri = `https://meet.google.com/${code}`;
  return {
    ...body,
    hangoutLink: uri,
    conferenceData: {
      conferenceSolution: { name: "Google Meet", key: { type: "hangoutsMeet" } },
      entryPoints: [{ entryPointType: "video", uri }],
    },
  };
};

const google = (
  account: string,
  method: string,
  path: string,
  query: [string, string][] = [],
  body?: Json,
): unknown => {
  const q = Object.fromEntries(query);
  if (!accounts.includes(account)) throw { kind: "not_signed_in", message: "mock" };
  const feature = needs(path);
  if (feature && !features.includes(feature)) throw { kind: "no_access", message: "mock" };
  if (path.startsWith("/tasks/v1/")) return googleTasks(account, method, path, q, body);
  if (path.startsWith("/drive/v3/files/")) return googleDrive(method, path, body);
  if (path === "/calendar/v3/freeBusy" && method === "POST") {
    const [from, to] = [new Date(String(body?.timeMin)), new Date(String(body?.timeMax))];
    const ids = ((body?.items as { id: string }[] | undefined) ?? []).map((i) => i.id);
    return { calendars: Object.fromEntries(ids.map((id) => [id, mockBusy(id, from, to)])) };
  }
  if (path === "/calendar/v3/users/me/calendarList") {
    return { items: calendars.filter((c) => ownerOf(c.id) === account) };
  }
  const m = path.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?(\/move|\/instances)?$/);
  if (!m) throw { kind: "google", message: `mock: no handler for ${path}` };
  const calId = decodeURIComponent(m[1]);
  // public holiday calendar of a country: two holidays in each month of the range
  if (calId.endsWith("#holiday@group.v.calendar.google.com") && method === "GET") {
    const from = new Date(q.timeMin);
    const items: Json[] = [];
    for (let d = new Date(from.getFullYear(), from.getMonth(), 1); d < new Date(q.timeMax); d.setMonth(d.getMonth() + 1)) {
      for (const day of [11, 25]) {
        const date = new Date(d.getFullYear(), d.getMonth(), day);
        items.push({
          id: `h${toDateKey(date)}`,
          summary: `Праздник ${calId.split("#")[0]}`,
          start: { date: toDateKey(date) },
          end: { date: toDateKey(addDays(date, 1)) },
          transparency: "transparent",
        });
      }
    }
    return { items, timeZone: localTimeZone() };
  }
  if (ownerOf(calId) !== account) throw { kind: "google", message: "404: Not Found" };
  const list = (events[calId] ??= []);
  const id = m[2] && decodeURIComponent(m[2]);
  const byStart = (a: Json, b: Json) => startOf(a).getTime() - startOf(b).getTime();

  if (method === "GET" && !id) {
    const items = flatten(list, new Date(q.timeMax)).filter((e) => {
      const text = q.q ? String(e.summary ?? "").toLowerCase().includes(q.q.toLowerCase()) : true;
      return text && e.status !== "cancelled" && startOf(e) < new Date(q.timeMax) && endOf(e) > new Date(q.timeMin);
    });
    // like Google: the event list includes the calendar time zone
    return { items: items.sort(byStart), timeZone: localTimeZone() };
  }
  body = withMeet(body, q);
  if (method === "POST" && !id) {
    if (list.some((e) => e.id === body?.id)) throw { kind: "google", message: "409: The requested identifier already exists." };
    const created = { id: `n${seq++}`, ...body };
    list.push(created);
    return created;
  }
  const index = list.findIndex((e) => e.id === id);
  if (m[3] === "/instances") {
    if (index === -1) throw { kind: "google", message: "mock: series not found" };
    const items = flatten([list[index], ...list.filter((e) => e.recurringEventId === id)], new Date(q.timeMax ?? FAR));
    return { items: q.showDeleted === "true" ? items : items.filter((e) => e.status !== "cancelled") };
  }
  // an occurrence not yet changed exists only in expanded form
  const instance = index === -1 ? flatten(list, FAR).find((e) => e.id === id) : undefined;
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
    else {
      list.splice(index, 1);
      // the series' changed occurrences go away together with it
      events[calId] = list.filter((e) => e.recurringEventId !== id);
    }
    return null;
  }
  throw { kind: "other", message: `mock: ${method}` };
};

/** For autotests: window.calmMock.outage = "network" | "503" — Google doesn't respond, null — responds again */
/** outage — network or Google failure; signIn "hang" — the browser never came back from sign-in (wait until cancel),
 *  "missing_scope" — the next sign-in comes back without the calendar boxes ticked;
 *  reopened — how many times the sign-in page was opened again */
/** slow — Google response delay, ms (to check the "Loading…" state) */
/** upload — what "Upload from computer" does: a file by default, "cancel" — the dialog was closed,
 *  "too_large" — the file is over the limit; uploaded, shared, trashed — what happened to Drive files */
const mockControl: {
  outage: "network" | "503" | null;
  signIn: "hang" | "missing_scope" | null;
  reopened: number;
  slow: number;
  upload: "cancel" | "too_large" | null;
  uploaded: string[];
  shared: { fileId: string; email: string }[];
  trashed: string[];
} = {
  outage: null,
  slow: 0,
  signIn: null,
  reopened: 0,
  upload: null,
  uploaded: [],
  shared: [],
  trashed: [],
};

/** Google Drive of the mock accounts: only sharing and the trash, as the app uses them */
const googleDrive = (method: string, path: string, body?: Json): unknown => {
  const m = path.match(/^\/drive\/v3\/files\/([^/]+)(\/permissions)?$/);
  const fileId = m ? decodeURIComponent(m[1]) : "";
  if (!m || !mockControl.uploaded.includes(fileId)) throw { kind: "google", message: "404: File not found" };
  if (m[2] && method === "POST") {
    mockControl.shared.push({ fileId, email: String(body?.emailAddress) });
    return { id: `p${++seq}`, role: body?.role, type: body?.type };
  }
  if (!m[2] && method === "PATCH") {
    if (body?.trashed) mockControl.trashed.push(fileId);
    return { id: fileId };
  }
  throw { kind: "other", message: `mock: ${method}` };
};

const mockUpload = (account: string): unknown => {
  if (!accounts.includes(account)) throw { kind: "not_signed_in", message: "mock" };
  if (!features.includes("drive")) throw { kind: "no_access", message: "mock" };
  if (mockControl.upload === "cancel") return null;
  if (mockControl.upload === "too_large") throw { kind: "file_too_large", message: "mock" };
  const id = `file${++seq}`;
  mockControl.uploaded.push(id);
  return {
    id,
    name: english ? "Quarterly report.pdf" : "Квартальный отчёт.pdf",
    mime_type: "application/pdf",
    web_view_link: `https://drive.google.com/file/d/${id}/view?usp=drivesdk`,
  };
};
let cancelSignIn: (() => void) | null = null;
(globalThis as unknown as { calmMock: typeof mockControl }).calmMock = mockControl;

const delay = <T>(value: T, ms = 250) => new Promise<T>((r) => setTimeout(() => r(value), ms));

/** .ics subscription in mock data: yoga on Mondays and Wednesdays from this week and a match on Saturday.
 *  A link with the word "broken" is not a calendar; calmMock.outage = "network" — offline for subscriptions too */
const mockFeed = (url: string): string => {
  if (mockControl.outage === "network") throw { kind: "network", message: "mock: no network" };
  if (url.includes("broken")) return "<html><body>Not found</body></html>";
  const stamp = (d: Date) => toDateKey(d).replaceAll("-", "");
  const saturday = addDays(week, (6 - week.getDay() + 7) % 7);
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "X-WR-CALNAME:Studio schedule",
    "BEGIN:VEVENT",
    "UID:yoga@mock",
    `DTSTART:${stamp(week)}T070000`,
    "DURATION:PT1H",
    "RRULE:FREQ=WEEKLY;BYDAY=MO,WE",
    "SUMMARY:Morning yoga",
    "LOCATION:Studio 5\\, Main Street 12",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:match@mock",
    `DTSTART:${stamp(saturday)}T180000`,
    `DTEND:${stamp(saturday)}T200000`,
    "SUMMARY:Football: City vs United",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
};

export const mockInvoke = async (cmd: string, args: Json = {}): Promise<unknown> => {
  switch (cmd) {
    case "auth_status":
      return { client_source: "file", accounts: accounts.map((email) => ({ email, signed_in: true, features })) };
    case "sign_in_reopen":
      mockControl.reopened += 1;
      return null;
    case "copy_sign_in_link":
      return cancelSignIn && copyText("https://accounts.google.com/o/oauth2/v2/auth?client_id=mock&state=mock");
    case "sign_in_cancel":
      cancelSignIn?.();
      cancelSignIn = null;
      return null;
    case "sign_in": {
      if (mockControl.signIn === "hang")
        return new Promise((_, reject) => {
          cancelSignIn = () => reject({ kind: "cancelled", message: "Sign-in cancelled" });
        });
      if (mockControl.signIn === "missing_scope") {
        mockControl.signIn = null;
        throw { kind: "missing_scope", message: "Calendar access was not granted" };
      }
      // sign in to the first of two accounts that isn't added yet; with a hint — to that account again
      const next = (args.hint as string | undefined) ?? [ME, WORK].find((a) => !accounts.includes(a)) ?? ME;
      accounts = [...new Set([...accounts, next])];
      features = FEATURES;
      return delay(next, 800);
    }
    case "sign_out":
      accounts = args.account ? accounts.filter((a) => a !== args.account) : [];
      return null;
    case "save_client_config":
      return null;
    case "google_request":
      if (mockControl.outage === "network") throw { kind: "network", message: "mock: no network" };
      if (mockControl.outage === "503") throw { kind: "google", message: "503: Backend Error" };
      return delay(
        google(
          String(args.account),
          String(args.method),
          String(args.path),
          args.query as [string, string][] | undefined,
          args.body as Json | undefined,
        ),
        250 + mockControl.slow,
      );
    case "upload_attachment":
      if (mockControl.outage === "network") throw { kind: "network", message: "mock: no network" };
      return delay(mockUpload(String(args.account)), 400);
    case "fetch_feed":
      return delay(mockFeed(String(args.url)));
    default:
      throw { kind: "other", message: `mock: unknown command ${cmd}` };
  }
};
