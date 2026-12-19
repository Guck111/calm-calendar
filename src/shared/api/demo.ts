import { DEMO } from "./active-account";
import type { AuthStatus } from "./types";
import { inTauri, invoke } from "./invoke";
import { t } from "../i18n";
import { addDays, toDateKey } from "../lib/date";
import { memoryEvents, memoryTasks, openTask } from "./memory";

export { DEMO, isDemo } from "./active-account";
export const demoStatus = (status: AuthStatus): AuthStatus =>
  status.clientSource !== "none" && status.accounts.some((a) => a.signedIn) ? status :
    { ...status, accounts: [{ email: DEMO, signedIn: true, features: ["tasks"] }] };

/** the sign-in card over the preview was closed: it stays closed until the next sign-in */
export const INTRO_KEY = "calm.demoIntro";

type Json = Record<string, unknown>;
type Data = { seq: number; events: Record<string, Json[]>; tasks: Record<string, Json[]> };

const seed = (): Data => {
  const today = new Date();
  const events = Array.from({ length: 15 }, (_, i) => {
    const day = i - 7;
    const start = addDays(today, day);
    start.setHours([10, 13, 17, 9][i % 4], 0, 0, 0);
    return {
      id: "day" + day, iCalUID: "day" + day, colorId: ["7", "5", "2", "3"][i % 4], example: ["team", "lunch", "walk", "yoga"][i % 4],
      start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + 3600000).toISOString() },
    };
  });
  const task = openTask("shopping", undefined, 1, { due: toDateKey(today) + "T00:00:00.000Z" });
  return { seq: 100, events: { sample: events }, tasks: { sample: [task] } };
};

const request = (data: Data, method: string, path: string, query: Record<string, string>, body?: Json) => {
  if (path === "/calendar/v3/users/me/calendarList") {
    return { items: [{ id: "sample", summary: t.demo.label, primary: true, selected: true, accessRole: "owner", backgroundColor: "#4f8ef7" }] };
  }
  if (path.startsWith("/tasks/v1/")) {
    const lists = { [DEMO]: [{ id: "sample", title: t.tasks.title }] };
    return memoryTasks(data.tasks, lists, () => ++data.seq, DEMO, method, path, query, body);
  }
  const match = path.match(/^\/calendar\/v3\/calendars\/(sample)\/events(?:\/([^/]+))?(\/instances)?$/);
  if (!match) throw { kind: "no_access", message: "Unavailable in demo" };
  return memoryEvents(data.events, "sample", match, () => "n" + ++data.seq, method, query, body);
};

let generation: number | undefined;
export const enterDemo = async () => {
  if (inTauri) generation = await invoke<number>("demo_generation");
};

let browserData: string | null = null;

export const clearDemo = async () => {
  browserData = null;
  if (generation !== undefined) await invoke("demo_clear", { generation });
  generation = undefined;
};

export const demoRequest = async <T>(method: string, path: string, query = {}, body?: unknown): Promise<T> => {
  for (;;) {
    const [revision, saved, epoch] = inTauri ? await invoke<[number, string | null, number]>("demo_read") : [0, browserData, undefined];
    if (epoch !== generation) throw { kind: "cancelled", message: "Demo ended" };
    const data: Data = saved ? JSON.parse(saved) : seed();
    const result = method === "GET" ? null : request(data, method, path, query, body as Json | undefined);
    if (!saved || method !== "GET") {
      const encoded = JSON.stringify(data);
      if (inTauri) {
        if (!await invoke<boolean>("demo_write", { revision, data: encoded })) continue;
      } else browserData = encoded;
    }
    for (const event of data.events.sample) {
      if (event.example && event.summary === undefined) event.summary = t.demo[event.example as keyof typeof t.demo];
    }
    for (const task of data.tasks.sample) task.title ??= t.demo.shopping;
    return (method === "GET" ? request(data, method, path, query) : result) as T;
  }
};
