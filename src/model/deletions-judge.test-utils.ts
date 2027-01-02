// The judge of deletions: a Google with two accounts of the person, a chain of what may happen, and what must hold whatever
// the app does. It knows nothing of how the app keeps its deletions, only what the person sees, presses and is left with:
//   1. a deletion takes away only what is off the screen at that moment, nothing the person has kept since, and no copy of a
//      meeting that lives on;
//   2. what is off the screen takes no change;
//   3. in the end nothing waits any more, and what was deleted and nobody touched since is gone.
import * as fc from "fast-check";
import { flatten, memoryEvents } from "@/shared/api/memory";
import type { AppError } from "@/shared/api/types";

type Json = Record<string, unknown>;
export const A = "a@x";
const B = "b@x";
export type Account = typeof A | typeof B;
const SPORT = "sport";
/** the person has it, the app does not show it */
const UNSEEN = "unseen";
const ownerOf = (calendar: string): Account => (calendar === B ? B : A);

/** Solo is in one account; Dentist and Standup, a series on the Mondays of January 2027, are organized by A with a copy in
 *  B. As at Google, the copy of an invitation has the id of the original */
const MEETINGS = ["Solo", "Dentist", "Standup"] as const;
type Meeting = (typeof MEETINGS)[number];
/** day: of a series, where it is planned; 0: a single event */
export type There = { meeting: Meeting; day: number; calendar: string; account: Account; raw: Json };
const nameOf = ({ meeting, day, calendar }: There): string => `${meeting}${day ? ` ${day}` : ""} in ${calendar}`;

const OFFLINE: AppError = { kind: "network", message: "offline" };
const FORBIDDEN: AppError = { kind: "google", status: 403, message: "403" };
const FAILURES = { offline: OFFLINE, busy: { kind: "google", status: 503, message: "503" } } satisfies Record<string, AppError>;
type How = "ok" | "lost" | keyof typeof FAILURES;

const at = (day: number, hour: number) => ({ dateTime: new Date(Date.UTC(2027, 0, day, hour)).toISOString(), timeZone: "UTC" });
const PATH = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;

/** What somebody does with a meeting on another device */
const ON_THE_PHONE = {
  "made a series": (e: Json) => void (e.recurrence ??= ["RRULE:FREQ=WEEKLY;COUNT=3"]),
  "made a single one": (e: Json) => void delete e.recurrence,
  "an hour later": (e: Json) => {
    for (const bound of ["start", "end"]) {
      const time = e[bound] as { dateTime?: string };
      if (time.dateTime) e[bound] = { ...time, dateTime: new Date(Date.parse(time.dateTime) + 3_600_000).toISOString() };
    }
  },
  "made all-day": (e: Json) => {
    const day = String((e.start as { dateTime?: string }).dateTime ?? "").slice(0, 10);
    if (day) Object.assign(e, { start: { date: day }, end: { date: `${day.slice(0, 8)}${String(Number(day.slice(8)) + 1).padStart(2, "0")}` } });
  },
  "deleted": (e: Json) => void (e.status = "cancelled"),
} satisfies Record<string, (event: Json) => void>;
type Change = keyof typeof ON_THE_PHONE | "to Sport" | "out of sight" | "one day deleted";

let worlds = 0;
type Taken = {
  gone: There;
  by: string;
  /** somebody changed the meeting on another device while the request was on its way */
  overtaken: boolean;
  /** Google took the guest's copy away after the organizer's */
  followed: boolean;
};
/** @param taken what a request of the app has taken away */
const googleOfTwo = (taken: (what: Taken) => void) => {
  const changes = new Map<Meeting, number>();
  // the queue of the app remembers ids: each world has its own
  const n = ++worlds;
  const meeting = (title: Meeting, day: number, organizer: Account, self: Account, more: Json = {}): Json => ({
    id: `${title.toLowerCase()}${n}`, iCalUID: `${title}${n}`, summary: title, start: at(day, 9), end: at(day, 10),
    organizer: { email: organizer, ...(organizer === self ? { self: true } : {}) }, ...more,
  });
  const weekly = { recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"] };
  const calendars: Record<string, Json[]> = {
    [A]: [meeting("Solo", 11, A, A), meeting("Dentist", 11, A, A), meeting("Standup", 4, A, A, weekly)],
    [SPORT]: [], [UNSEEN]: [],
    [B]: [meeting("Dentist", 11, A, B), meeting("Standup", 4, A, B, weekly)],
  };
  const present = (): There[] =>
    Object.keys(calendars).flatMap((calendar) => flatten(calendars[calendar]).filter(({ status }) => status !== "cancelled").map((raw) => {
      const planned = raw.originalStartTime as { dateTime?: string; date?: string } | undefined;
      return { meeting: raw.summary as Meeting, day: planned ? new Date(planned.dateTime ?? `${planned.date}T00:00Z`).getUTCDate() : 0, calendar, account: ownerOf(calendar), raw: { ...raw } };
    }));
  const isOf = (id: unknown) => (e: Json) => e.id === id || e.recurringEventId === id;
  const organizing = () => [A, SPORT, UNSEEN].flatMap((calendar) => calendars[calendar]);
  /** What the organizer has now the guest has too: of the meetings that were changed */
  const mirror = (before: Json[]) => {
    const now = organizing();
    const of = (events: Json[], id: unknown) => JSON.stringify(events.filter(isOf(id)));
    for (const { id } of calendars[B].filter((e) => !e.recurringEventId)) {
      if (of(before, id) === of(now, id)) continue;
      calendars[B] = [...calendars[B].filter((e) => !isOf(id)(e)), ...now.filter(isOf(id)).map((e) => ({ ...e, organizer: { email: A } }))];
    }
  };
  const copyOf = (events: Json[]): Json[] => JSON.parse(JSON.stringify(events)) as Json[];

  type Held = { by: string; answer: (how: How) => void };
  const world = {
    network: true,
    /** nothing can be written to it */
    isDiskFull: false,
    signedIn: [A, B] as Account[],
    /** Google lets nothing be deleted in their calendars */
    forbidden: [] as Account[],
    /** the meetings of which it has refused a deletion */
    refused: new Set<string>(),
    /** requests that wait for their answer; undefined: each is answered at once */
    held: undefined as Held[] | undefined,
    present,
    shows: ({ calendar, account }: There): boolean => calendar !== UNSEEN && world.signedIn.includes(account),
    phone: (title: Meeting, change: Change): void => {
      const from = [A, SPORT, UNSEEN].find((calendar) => calendars[calendar].some((e) => e.summary === title && !e.recurringEventId));
      const event = from && calendars[from].find((e) => e.summary === title && !e.recurringEventId);
      if (!from || !event) return;
      changes.set(title, (changes.get(title) ?? 0) + 1);
      const before = copyOf(organizing());
      const its = isOf(event.id);
      if (change === "to Sport" || change === "out of sight") {
        const to = change === "to Sport" ? SPORT : UNSEEN;
        if (from === to) return;
        calendars[to].push(...calendars[from].filter(its));
        calendars[from] = calendars[from].filter((e) => !its(e));
      } else if (change === "one day deleted") {
        const day = flatten(calendars[from]).find((e) => e.recurringEventId === event.id && String((e.start as { dateTime?: string }).dateTime).startsWith("2027-01-18"));
        if (day) calendars[from] = [...calendars[from].filter(({ id }) => id !== day.id), { ...day, status: "cancelled" }];
      } else {
        // the days of a series changed whole are made anew
        calendars[from] = calendars[from].filter((e) => e.recurringEventId !== event.id);
        ON_THE_PHONE[change](event);
        if (change === "deleted") calendars[from] = calendars[from].filter((e) => e !== event);
      }
      mirror(before);
    },
    /** by: which press the request comes from, to tell a deletion from a save that cuts a series */
    request: async (by: string, account: string, method: string, path: string, query: Record<string, string> = {}, body?: Json): Promise<unknown> => {
      const parts = PATH.exec(path) as RegExpExecArray;
      const calendar = decodeURIComponent(parts[1]);
      if (!world.network) throw OFFLINE;
      if (!world.signedIn.includes(account as Account)) throw { kind: "not_signed_in", message: account } satisfies AppError;
      const asItLeft = new Map(changes);
      const reach = (): unknown => {
        const before = present();
        if (by === "deletion" && method !== "GET" && world.forbidden.includes(account as Account)) {
          for (const { meeting, raw } of before) if ([raw.id, raw.recurringEventId].includes(decodeURIComponent(parts[2]))) world.refused.add(meeting);
          throw FORBIDDEN;
        }
        const organized = copyOf(organizing());
        try {
          const answer = memoryEvents(calendars, calendar, parts, () => `made${n}`, method, query, body);
          return answer && (JSON.parse(JSON.stringify(answer)) as unknown);
        } catch (e) {
          throw { ...(e as AppError), status: Number((e as AppError).message.slice(0, 3)) };
        } finally {
          if (method !== "GET") {
            if (calendar !== B) mirror(organized);
            const left = new Set(present().map(nameOf));
            for (const there of before) if (!left.has(nameOf(there))) taken({
              gone: there, by, overtaken: asItLeft.get(there.meeting) !== changes.get(there.meeting), followed: there.calendar !== calendar,
            });
          }
        }
      };
      if (method === "GET" || !world.held) return reach();
      return new Promise((done, fail) => world.held?.push({
        by,
        answer: (how) => {
          if (how !== "ok" && how !== "lost") return fail(FAILURES[how]);
          try {
            const answer = reach();
            if (how === "lost") fail(OFFLINE);
            else done(answer);
          } catch (e) {
            fail(e);
          }
        },
      }));
    },
  };
  return world;
};
export type World = ReturnType<typeof googleOfTwo>;

/** The app as the person has it */
export type Subject = {
  /** what the person sees now */
  sees: () => There[];
  /** Whether the app took it: what is not seen takes no change. The change itself goes to Google in its own time */
  recolor: (event: There) => boolean;
  /** to Sport and back, for a single event of A */
  move: (event: There) => boolean;
  /** "this and following" renamed */
  rename: (event: There) => boolean;
  /** false: not now, as while its move to another calendar is on the way */
  delete: (event: There, scope: "this" | "following") => boolean;
  /** takes back the last deletion that can be; the ones it was of */
  undo: () => boolean | Promise<boolean>;
  /** takes one back that waits in the list, or that Google has refused */
  restore?: (which: number) => boolean | Promise<boolean>;
  /** Signs out of the account, with this answer to the question if there is one, and in again. false: stayed */
  signOut?: (account: Account, confirms: boolean) => Promise<boolean>;
  /** The page is gone in the middle of whatever it does, and starts anew with what is on the disk */
  restart?: () => Promise<void>;
  /** Google is read again, and what waits is tried */
  refresh: () => Promise<void> | void;
  /** deletions that may still go: not the ones Google has refused for good */
  waits: () => number;
};

const step = <const Does extends string, Rest extends object>(weight: number, does: Does, rest: { [K in keyof Rest]: fc.Arbitrary<Rest[K]> }) =>
  ({ weight, arbitrary: fc.record({ does: fc.constant(does), ...rest }) as unknown as fc.Arbitrary<{ does: Does } & Rest> });
const which = { meeting: fc.constantFrom(...MEETINGS), day: fc.constantFrom(4, 11, 18), of: fc.constantFrom<Account>(A, B) };
const change = fc.constantFrom<Change>("made a series", "made a single one", "an hour later", "made all-day", "deleted", "to Sport", "out of sight", "one day deleted");
const anyStep = fc.oneof(
  step(6, "delete", { ...which, following: fc.boolean() }),
  step(4, "recolor", { ...which, stale: fc.boolean() }),
  step(2, "move", which),
  step(2, "rename", which),
  step(2, "undo", {}),
  step(2, "restore", { which: fc.nat(3) }),
  step(2, "restart", {}),
  step(2, "signOut", { of: fc.constantFrom<Account>(A, B), confirms: fc.constantFrom(true, true, false) }),
  step(6, "refresh", {}),
  step(7, "answer", { which: fc.nat(3), how: fc.constantFrom<How>("ok", "ok", "ok", "lost", "offline", "busy") }),
  step(4, "phone", { meeting: which.meeting, change }),
  step(1, "network", { is: fc.boolean() }),
  step(1, "disk", { isFull: fc.boolean() }),
  step(1, "forbidden", { accounts: fc.subarray<Account>([A, B]) }),
  step(1, "signedIn", { accounts: fc.subarray<Account>([A, B]) }),
);
export type Step = typeof anyStep extends fc.Arbitrary<infer S> ? S : never;
export const anyChain = fc.array(anyStep, { minLength: 3, maxLength: 14 });

/** nothing here waits for a clock, only for promises */
export const settle = async (): Promise<void> => {
  for (let i = 0; i < 300; i++) await Promise.resolve();
};

/** @param passed gets the name of a known loss that was met
 *  @param isAtRandom nobody signs out while a meeting that both accounts have is deleted by the person and still at Google: the
 *  deletion waits, or was refused, or ended another way. After a sign-out its copies are deleted and taken back each by itself,
 *  which the judge, holding most by the meeting, does not tell in every chain: the cases written by hand play that.
 *  Nor does anybody delete again a day that has come back while an earlier deletion waits for one of its copies (#578): that
 *  has cases written by hand too
 *  @returns what went wrong */
export const judged = async (steps: Step[], appOn: (world: World) => Subject, passed = new Set<string>(), isAtRandom = false): Promise<string[]> => {
  const wrong = new Set<string>();
  /** what the person has changed or taken back since they last deleted it, copies of the meeting too */
  const kept = new Map<string, "edit" | "undo">();
  /** what was changed on another device or moved by the person: the deletion may end there for a good reason */
  const touched = new Set<Meeting>();
  /** what they have deleted and not taken back */
  const pressed = new Set<string>();
  /** where the deleted ones were at the press; those that are not there; the meetings of those that were not and are again */
  const places = new Map<string, string>();
  const away = new Set<string>();
  const cameBack = new Set<string>();
  const placeOf = ({ calendar, raw }: There) => [calendar, raw.id, JSON.stringify(raw.originalStartTime)].join(" ");
  /** chosen while the person saw the organizer's of that day: the meeting, not a copy that was left alone on the screen */
  const whole = new Set<string>();
  /** deleted while the other account did not show its copy */
  const silent = new Set<string>();
  /** deleted here and not in Google when the person signed out of its account */
  const lost = new Set<string>();
  /** The guest's account was signed out of and in again while the meeting was deleted: from then on each copy is deleted and
   *  taken back by itself, but the organizer's still takes the guest's along, a loss the design names */
  const parted = new Set<Meeting>();
  const meetingOf = ({ meeting, day }: Pick<There, "meeting" | "day">) => `${meeting} ${day}`;
  /** what the person deletes, changes or takes back as one: the meeting with its copies, until they are parted */
  const oneOf = (e: Pick<There, "meeting" | "day" | "account">) => (parted.has(e.meeting) ? `${meetingOf(e)} in ${e.account}` : meetingOf(e));
  const judgeSignOut = ({ gone, by, overtaken, followed }: Taken) => {
    if (by === "deletion" && !followed && !overtaken && lost.has(nameOf(gone))) wrong.add(`signed out, yet deleted: ${nameOf(gone)}`);
  };
  /** An event that became another one and came back while the deletion waited, also when the person has edited it since, but
   *  never when they have taken the deletion back */
  const isCameBack = ({ gone, followed }: Taken) =>
    cameBack.has(meetingOf(gone)) && kept.get(oneOf(gone)) !== "undo" && (followed || places.has(placeOf(gone)));
  const world: World = googleOfTwo((deleted) => {
    const { gone, by, overtaken, followed } = deleted;
    judgeSignOut(deleted);
    if (by !== "deletion" || !world.shows(gone)) return;
    // the losses the rule leaves (section 7 of the design): a change in the split second between the read and the request; a
    // copy in an account that did not answer when the person deleted; an event that came back (isCameBack)
    if (overtaken || (followed && (silent.has(meetingOf(gone)) || parted.has(gone.meeting)))) return;
    if (away.has(placeOf(gone))) cameBack.add(meetingOf(gone));
    if (isCameBack(deleted)) return void passed.add("came back");
    if (gone.account === B && whole.has(meetingOf(gone)) && world.present().some((e) => e.account === A && meetingOf(e) === meetingOf(gone))) wrong.add(`the meeting lives, its copy deleted: ${nameOf(gone)}`);
    if (kept.has(oneOf(gone))) wrong.add(`kept, yet deleted: ${nameOf(gone)}`);
    // a copy the deletion does not know of stays on the screen until Google takes it away after the organizer's
    else if (!(followed && pressed.has(oneOf(gone))) && app.sees().some((seen) => nameOf(seen) === nameOf(gone))) wrong.add(`seen, yet deleted: ${nameOf(gone)}`);
  });
  /** what the last deletion took and no earlier one had */
  let lastChosen: string[] = [];
  const app = appOn(world);
  world.held = [];
  const refresh = async () => {
    await app.refresh();
    await settle();
  };
  await refresh();
  /** each event as it was on the screen last */
  const lastSeen = new Map<string, There>();

  const found = ({ meeting, day, of }: { meeting: Meeting; day: number; of: Account }): There | undefined => {
    const its = app.sees().filter((e) => e.meeting === meeting && e.account === of);
    return its.find((e) => e.day === day) ?? its.find((e) => e.day === 0);
  };
  const changed = (event: There | undefined, press: (event: There) => boolean, takes: (e: There) => boolean = (e) => e.day === event?.day) => {
    const seen = app.sees();
    if (event && press(event)) for (const e of seen) if (e.meeting === event.meeting && takes(e) && !kept.has(oneOf(e))) kept.set(oneOf(e), "edit");
  };
  /** what the person has taken back is seen, and is not to go from now on */
  const seenAgain = (before: Set<string>) => {
    for (const e of app.sees().filter((one) => !before.has(nameOf(one)))) {
      kept.set(oneOf(e), "undo");
      pressed.delete(oneOf(e));
      if (e.account === A) whole.delete(meetingOf(e));
    }
  };
  const part = (meeting: Meeting) => {
    const days = [...new Set([...world.present(), ...app.sees()].filter((e) => e.meeting === meeting).map(({ day }) => day))];
    for (const day of days) whole.delete(meetingOf({ meeting, day }));
    if (parted.has(meeting)) return;
    const were = days.map((day) => ({ day, one: oneOf({ meeting, day, account: A }) }));
    parted.add(meeting);
    for (const { day, one } of were) {
      const [organizers, guests] = ([A, B] as Account[]).map((account) => oneOf({ meeting, day, account }));
      const how = kept.get(one);
      if (how) for (const copy of [organizers, guests]) kept.set(copy, how);
      // the deletion goes on without the guest's address
      if (pressed.delete(one)) pressed.add(organizers);
      lastChosen = lastChosen.map((it) => (it === one ? organizers : it));
    }
  };
  /** back at Google, but off the screen: an earlier deletion still waits for it */
  const isStillDeleted = (e: There, seen: Set<string>) => world.shows(e) && !seen.has(nameOf(e)) && cameBack.has(meetingOf(e));
  const play: { [Does in Step["does"]]: (s: Extract<Step, { does: Does }>) => unknown } = {
    delete: (s) => {
      const event = found(s);
      if (!event) return;
      // read in one account before the other, the copies stand as two lines (areOneMeeting), each deleted by itself: not judged
      const standsAt = ({ raw }: There) => JSON.stringify([raw.start, raw.originalStartTime]);
      if (app.sees().some((e) => e.meeting === event.meeting && (e.day === event.day || !e.day || !event.day) && standsAt(e) !== standsAt(event))) return;
      const scope = s.following && event.day ? "following" : "this";
      // what the person sees may be other at Google by now
      const accounts = app.sees().filter((e) => e.meeting === event.meeting && e.day === event.day).map(({ account }) => account);
      const isTaken = (e: There) => !parted.has(e.meeting) || accounts.includes(e.account);
      const chosen = [...world.present(), ...app.sees()].filter((e) => e.meeting === event.meeting && isTaken(e) && (e.day === event.day || (scope === "following" && e.day > event.day)));
      const seen = new Set(app.sees().map(nameOf));
      const isOfOrganizer = app.sees().some((e) => e.meeting === event.meeting && e.day === event.day && e.account === A);
      if (isAtRandom && chosen.some((e) => isStillDeleted(e, seen))) return;
      if (!app.delete(event, scope)) return;
      // it does not wait then: tried once, it may come back on the screen
      if (world.isDiskFull) touched.add(s.meeting);
      lastChosen = chosen.map(oneOf).filter((it) => !pressed.has(it));
      for (const e of chosen) {
        kept.delete(oneOf(e));
        lost.delete(nameOf(e));
        silent.delete(meetingOf(e));
        whole.delete(meetingOf(e));
        pressed.add(oneOf(e));
        cameBack.delete(meetingOf(e));
        places.set(placeOf(e), meetingOf(e));
      }
      for (const e of chosen) {
        if (!seen.has(nameOf(e))) silent.add(meetingOf(e));
        // parted, the organizer's may be deleted alone, with the copy in a deletion of its own
        else if (isOfOrganizer && e.account === A && (!parted.has(e.meeting) || accounts.includes(B))) whole.add(meetingOf(e));
      }
    },
    recolor: (s) => {
      if (!s.stale) return changed(found(s), app.recolor);
      // the card was opened before the event went off the screen
      const event = [...lastSeen.values()].find((e) => e.meeting === s.meeting && e.account === s.of && [s.day, 0].includes(e.day));
      const isIn = (events: There[]) => events.some((e) => event && nameOf(e) === nameOf(event));
      if (event && app.waits() > 0 && pressed.has(oneOf(event)) && isIn(world.present().filter(world.shows)) && !isIn(app.sees()) && app.recolor(event)) wrong.add(`changed, though not seen: ${nameOf(event)}`);
    },
    move: (s) => {
      touched.add(s.meeting);
      changed(found({ ...s, of: A }), (event) => event.day === 0 && app.move(event));
    },
    rename: (s) => {
      const event = found(s);
      if (event && event.day > 0 && event.account === A) changed(event, app.rename, (e) => e.day >= event.day);
    },
    undo: async () => {
      const before = new Set(app.sees().map(nameOf));
      if (!(await app.undo())) return;
      // all that press took is not to go from now on, also what a full disk has not brought back yet
      for (const it of lastChosen) {
        kept.set(it, "undo");
        whole.delete(it.split(" in ")[0]);
      }
      seenAgain(before);
    },
    restore: async ({ which: n }) => {
      const before = new Set(app.sees().map(nameOf));
      // on a full disk it is not taken back yet, and the person is told so
      if (world.isDiskFull || !(await app.restore?.(n))) return;
      seenAgain(before);
    },
    signOut: async ({ of, confirms }) => {
      if (!app.signOut) return;
      if (isAtRandom && world.present().some((e) => e.meeting !== "Solo" && pressed.has(oneOf(e)))) return;
      const signingOut = app.signOut(of, confirms);
      // it waits for what is on its way
      for (let i = 0; i < 8; i++) {
        world.held?.splice(0).forEach((one) => one.answer("ok"));
        await settle();
      }
      if (!(await signingOut)) return;
      await settle();
      const deleted = world.present().filter((there) => pressed.has(oneOf(there)));
      for (const e of deleted) {
        const isWhole = whole.has(meetingOf(e));
        // without the organizer's address the whole deletion ends; without the guest's it goes on
        if (of === A ? e.account === A || isWhole : e.account === B && !isWhole) lost.add(nameOf(e));
        // without the guest's account the organizer's event still has to go
        if (of === A) touched.add(e.meeting);
      }
      if (of === B) for (const { meeting } of deleted) part(meeting);
      for (const e of deleted) if (of === B && e.account === B) pressed.delete(oneOf(e));
    },
    restart: () => app.restart?.(),
    refresh,
    answer: (s) => world.held?.splice(s.which % Math.max(world.held.length, 1), 1)[0]?.answer(s.how),
    phone: (s) => {
      touched.add(s.meeting);
      world.phone(s.meeting, s.change);
    },
    network: (s) => (world.network = s.is),
    disk: (s) => (world.isDiskFull = s.isFull),
    forbidden: (s) => (world.forbidden = s.accounts),
    signedIn: (s) => (world.signedIn = s.accounts),
  };
  for (const s of steps) {
    for (const e of app.sees()) lastSeen.set(nameOf(e), e);
    await play[s.does](s as never);
    await settle();
    const there = new Set(world.present().map(placeOf));
    for (const [place, meeting] of places) {
      if (!there.has(place)) away.add(place);
      else if (away.delete(place)) cameBack.add(meeting);
    }
  }

  world.network = true;
  world.isDiskFull = false;
  world.forbidden = [];
  world.signedIn = [A, B];
  for (let i = 0; i < 6; i++) {
    const held = world.held?.splice(0) ?? [];
    world.held = undefined;
    held.forEach((one) => one.answer("ok"));
    await settle();
    await refresh();
  }
  for (const e of world.present()) {
    const its = oneOf(e);
    const isUntouched = !touched.has(e.meeting) && !world.refused.has(e.meeting) && !kept.has(its) && !silent.has(meetingOf(e));
    if (isUntouched && pressed.has(its) && places.has(placeOf(e))) wrong.add(`deleted, yet there: ${nameOf(e)}`);
  }
  if (app.waits() > 0) wrong.add("a deletion still waits");
  return [...wrong];
};
