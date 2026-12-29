// The judge judged: it finds the three ways the list of decisions (stopped on 2026-12-29) deleted a meeting the person had
// kept, and has nothing to say against the four lines of the new rule.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { afterEarlierWrites } from "@/shared/api/write-queue";
import type { AppError } from "@/shared/api/types";
import { A, anyChain, judged, settle, type Step, type Subject, type There, type World } from "./deletions-judge.test-utils";

type Raw = Record<string, unknown> & { recurrence?: string[] };
type Address = { calendar: string; account: string; id: string; day?: { series: string; at: number }; organizes: boolean; done?: true };
type Waiting = { from: boolean; addresses: Address[]; failed?: true };
/** what the old rule did wrong: a deletion that had left the list went all the same, out of the queue or started a second
 *  time for a save; and it went after the event into another calendar */
type Old = "queued" | "follows" | "again";

const planned = ({ raw }: There) => Date.parse(String((raw.originalStartTime as { dateTime?: string } | undefined)?.dateTime));
const takes = ({ from, addresses }: Waiting, e: There) =>
  addresses.some((a) => a.calendar === e.calendar && (a.day
    ? e.raw.recurringEventId === a.day.series && (from ? planned(e) >= a.day.at : planned(e) === a.day.at)
    : e.raw.id === a.id));

const sketch = (old?: Old) => (world: World): Subject => {
  let list: Waiting[] = [];
  let screen: There[] = [];
  const busy = new Set<Waiting>();
  const moving: unknown[] = [];
  const ask = (by: string, { account, calendar }: Pick<Address, "account" | "calendar">, method: string, id: string, body?: object) =>
    world.request(by, account, method, `/calendar/v3/calendars/${encodeURIComponent(calendar)}/events/${id}`, {}, body as never) as Promise<Raw>;
  const isHidden = (e: There) => list.some((w) => !(old && w.failed) && takes(w, e));

  const unlessGone = (e: unknown): "empty" => {
    if ([404, 410].includes((e as AppError).status ?? 0)) return "empty";
    throw e;
  };
  const read = async (a: Address, id: string): Promise<Raw | "empty"> => {
    try {
      const found = await ask("read", a, "GET", id);
      return found.status === "cancelled" ? "empty" : found;
    } catch (e) {
      return unlessGone(e);
    }
  };
  /** the request that deletes it, or why there is none */
  const at = async (a: Address, from: boolean): Promise<"empty" | "other" | (() => Promise<unknown>)> => {
    const found = await read(a, a.day?.series ?? a.id);
    const moved = old === "follows" && !a.day && found === "empty" ? world.present().find((e) => e.raw.id === a.id && e.account === a.account) : undefined;
    if (moved) return () => ask("deletion", moved, "DELETE", a.id);
    if (found === "empty") return "empty";
    if (Boolean(found.recurrence) !== Boolean(a.day)) return "other";
    if (!a.day) return () => ask("deletion", a, "DELETE", a.id);
    const day = await read(a, a.id);
    const start = Date.parse(String((found.start as { dateTime?: string }).dateTime));
    if (Number.isNaN(start) || new Date(start).getUTCHours() !== new Date(a.day.at).getUTCHours()) return "other";
    if (!from) return day === "empty" ? "empty" : () => ask("deletion", a, "DELETE", a.id);
    if (a.day.at <= start) return () => ask("deletion", a, "DELETE", a.day?.series as string);
    const until = new Date(a.day.at - 1000).toISOString().replace(/[-:]|\.\d+/g, "");
    return () => ask("deletion", a, "PATCH", a.day?.series as string, { recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${until}`] });
  };
  const through = async (w: Waiting, isStopped: () => boolean): Promise<void> => {
    const left = w.addresses.filter((a) => !a.done).sort((a, b) => Number(b.organizes) - Number(a.organizes));
    const found = new Map<Address, Awaited<ReturnType<typeof at>>>();
    for (const a of left) {
      try {
        found.set(a, await at(a, w.from));
      } catch {
        if (a.organizes) throw OFF;
      }
    }
    const ends = [...found].some(([a, what]) => what === "other" || (what === "empty" && a.organizes));
    if (ends) return void (list = list.filter((other) => other !== w));
    for (const [a, what] of found) {
      if (isStopped()) return;
      if (typeof what === "function" && (await what().catch(unlessGone)) === "empty" && a.organizes) return void (list = list.filter((other) => other !== w));
      a.done = true;
    }
    if (left.some((a) => !a.done)) throw OFF;
    list = list.filter((other) => other !== w);
  };
  const OFF = new Error("waits");
  const send = async (w: Waiting, started: "alone" | "for a save" = "alone"): Promise<void> => {
    if (busy.has(w) && started === "alone") return;
    busy.add(w);
    const goesAnyway = old === "queued" || (old === "again" && started === "for a save");
    const [first] = w.addresses;
    try {
      // the copies of a meeting have one id: the queue is entered once
      await afterEarlierWrites(first.day?.series ?? first.id, () => through(w, () => !goesAnyway && !list.includes(w)));
    } catch {
      w.failed = true;
    } finally {
      busy.delete(w);
    }
  };
  const change = (e: There, body: object, takesBack: (w: Waiting) => boolean) => {
    if (isHidden(e)) return false;
    if (old) list = list.filter((w) => !takesBack(w));
    void afterEarlierWrites(String(e.raw.recurringEventId ?? e.raw.id), () => ask("change", e, "PATCH", String(e.raw.id), body)).catch(() => {});
    return true;
  };

  return {
    sees: () => screen.filter((e) => !isHidden(e)),
    recolor: (e) => change(e, { colorId: "2" }, (w) => takes(w, e)),
    move: (e) => {
      const to = e.calendar === A ? "sport" : A;
      moving.push(e.raw.id);
      void afterEarlierWrites(String(e.raw.id), () => world.request("change", A, "POST", `/calendar/v3/calendars/${encodeURIComponent(e.calendar)}/events/${String(e.raw.id)}/move`, { destination: to }))
        .catch(() => {}).finally(() => moving.splice(moving.indexOf(e.raw.id), 1));
      if (old) list = list.filter((w) => !takes(w, e));
      return true;
    },
    rename: (e) => {
      if (old === "again") for (const w of list) if (w.addresses[0].day?.series === e.raw.recurringEventId) void send(w, "for a save");
      return change(e, { description: "renamed" }, () => false);
    },
    delete: (e, scope) => {
      if (moving.includes(e.raw.id)) return false;
      const copies = screen.filter((c) => c.meeting === e.meeting && c.day === e.day && !isHidden(c));
      list.push({
        from: scope === "following",
        addresses: copies.map((c) => ({
          calendar: c.calendar, account: c.account, id: String(c.raw.id), organizes: Boolean((c.raw.organizer as { self?: true }).self),
          ...(c.day ? { day: { series: String(c.raw.recurringEventId), at: planned(c) } } : {}),
        })),
      });
      return true;
    },
    undo: () => {
      const last = list.filter((w) => (old ? !w.failed : !busy.has(w))).at(-1);
      list = list.filter((w) => w !== last);
      return last !== undefined;
    },
    refresh: async () => {
      if (world.network) screen = [...screen.filter((e) => !world.shows(e) && world.signedIn.length < 2), ...world.present().filter(world.shows)];
      for (const w of list) void send(w);
      await settle();
    },
    waits: () => list.length,
  };
};

const solo = { meeting: "Solo", day: 11, of: A } as const;
const monday = (day: 11 | 18) => ({ meeting: "Standup", day, of: A }) as const;
const [refresh, ok, busy]: Step[] = [{ does: "refresh" }, { does: "answer", which: 0, how: "ok" }, { does: "answer", which: 0, how: "busy" }];
const recolor = (what: typeof solo | ReturnType<typeof monday>): Step => ({ does: "recolor", ...what, stale: false });
const remove = (what: typeof solo | ReturnType<typeof monday>): Step => ({ does: "delete", ...what, following: false });

const LOSSES: [Old, string, Step[]][] = [
  ["queued", "Solo in a@x", [recolor(solo), remove(solo), refresh, { does: "undo" }, ok, ok]],
  ["follows", "Solo in sport", [remove(solo), refresh, busy, { does: "phone", meeting: "Solo", change: "to Sport" }, { does: "network", is: false }, refresh, { does: "network", is: true }, refresh, recolor(solo), ok, ok]],
  ["again", "Standup 11 in a@x", [remove(monday(11)), refresh, { does: "rename", ...monday(18) }, busy, recolor(monday(11)), ok, ok]],
];

describe("the judge of deletions", () => {
  it.each(LOSSES)("finds what was lost by the old rule: a deletion that is %s", async (old, lost, steps) => {
    expect(await judged(steps, sketch(old))).toContain(`kept, yet deleted: ${lost}`);
    expect(await judged(steps, sketch())).toEqual([]);
  });

  it("lets the loss the design names pass, by its name: moved away on the phone, seen there and moved back while the deletion waits", async () => {
    const dentist = { meeting: "Dentist", day: 11, of: A } as const;
    const steps: Step[] = [
      { does: "delete", ...dentist, following: false }, refresh, { does: "phone", meeting: "Dentist", change: "to Sport" }, refresh,
      { does: "move", ...dentist }, { does: "answer", which: 0, how: "offline" }, ok, refresh, ok,
    ];
    const passed = new Set<string>();
    expect(await judged(steps, sketch(), passed)).toEqual([]);
    expect([...passed]).toEqual(["came back"]);
  });

  const holds = (old: Old | undefined, numRuns: number, seed?: number, said = "") =>
    fc.assert(fc.property(anyChain, async (steps) => {
      const wrong = await judged(steps, sketch(old));
      if (wrong.some((what) => what.includes(said))) throw new Error(wrong.join("; "));
    }), { numRuns, seed });

  it.each(LOSSES)("finds something wrong by itself: %s", async (old) => {
    await expect(holds(old, 3000, 1, "kept, yet deleted")).rejects.toMatchObject({ cause: { message: expect.stringContaining("kept, yet deleted") as string } });
  });

  it("has nothing against the new rule", () => holds(undefined, 1500));
});
