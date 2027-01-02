// One event from one draft, however many times it is saved. A request may reach Google while its answer is lost on the
// way back; the next one has the same id, so Google says that the event is there instead of making a second one.
import { isTransient, toAppError, type HttpMethod } from "./bridge";
import { withCallSite } from "./invoke";
import type { FullEvent } from "./google-events";
import type { AppError, Creation, EventDraft } from "./types";

type Body = Record<string, unknown>;
type Query = Record<string, string>;
export type Send = <T>(calendarId: string, method: HttpMethod, suffix: string, query?: Query, body?: Body) => Promise<T>;

/** Google may have done the request: its answer did not come, or could not be read. Without the saved sign-in the request
 *  never left the computer */
export const answerLost = (e: AppError): boolean => (isTransient(e) && e.kind !== "unavailable") || e.kind === "timeout" || e.kind === "other";

/** The error of a new event that may be in Google all the same */
export const mayBeMade = (e: AppError): boolean => e.draft?.creation !== undefined;

/** The error together with what the save has already done: the next save of the draft starts from it */
export const withProgress = (e: unknown, draft: Partial<EventDraft>, message = toAppError(e).message): AppError =>
  withCallSite({ ...toAppError(e), message, draft }, e);

/** Letters a–v and digits, 5–1024 of them: https://developers.google.com/workspace/calendar/api/v3/reference/events (id) */
export const newCreation = (calendarId: string): Creation => ({
  id: crypto.randomUUID().replaceAll("-", ""),
  calendarId,
  tried: [],
});

/** An event deleted in Google keeps its id: the one made instead of it takes the next */
const nextId = (id: string): string => `${id}0`;

/** Every request for a Meet call has its own number: the call it asks for is the same */
const fieldText = (value: unknown): string => JSON.stringify(value, (key, v) => (key === "requestId" ? undefined : v));

export const triedOnce = (creation: Creation, body: Body): Creation => ({
  ...creation,
  tried: [...creation.tried, Object.fromEntries(Object.entries(body).map(([field, value]) => [field, fieldText(value)]))],
});

/** "As in the calendar" also drops the event's own list of reminders. No repeat is an empty list, as for a series */
const CLEARED: Body = { reminders: { useDefault: true, overrides: null }, recurrence: [] };

const HIDDEN = "extendedProperties";
type Hidden = Record<string, Record<string, unknown>>;
/** Google changes the hidden fields one by one: one tried before and not wanted now stays unless it is named with a null
 *  https://developers.google.com/workspace/calendar/api/guides/extended-properties */
const hiddenNow = (tried: Creation["tried"], now: Hidden = {}): Hidden => {
  const before = tried.flatMap((sent) => (sent[HIDDEN] ? Object.entries(JSON.parse(sent[HIDDEN]) as Hidden) : []));
  const result: Hidden = {};
  for (const [scope, fields] of before) for (const key of Object.keys(fields)) result[scope] = { ...result[scope], [key]: null };
  for (const [scope, fields] of Object.entries(now)) result[scope] = { ...result[scope], ...fields };
  return result;
};

/** Fields that may differ in the event one of the earlier requests made. Start and end go together, Google checks them
 *  as a pair */
const changedSince = (tried: Creation["tried"], body: Body): Body => {
  const differs = (field: string) => tried.some((sent) => sent[field] !== (field in body ? fieldText(body[field]) : undefined));
  const changed = [...tried.flatMap(Object.keys), ...Object.keys(body)].filter(differs);
  if (changed.includes("start") || changed.includes("end")) changed.push("start", "end");
  return Object.fromEntries(changed.map((field) =>
    [field, field === HIDDEN ? hiddenNow(tried, body[HIDDEN] as Hidden | undefined) : (body[field] ?? CLEARED[field] ?? null)]));
};

const madeBefore = async (send: Send, { calendarId, id }: Creation): Promise<FullEvent | undefined> => {
  try {
    const event = await send<FullEvent>(calendarId, "GET", `/${id}`);
    return event.status === "cancelled" ? undefined : event;
  } catch (e) {
    if (toAppError(e).status === 404) return undefined;
    throw e;
  }
};

/** What is done with the event an earlier request made */
type Seen = { look: () => (event: FullEvent) => void; lacks: (event: FullEvent, body: Body) => Body };

/** @param look called before Google is asked for an event of an earlier request; what it returns is told of that event when
 *  it is as it is to be: no request brings it then
 *  @param lacks the part of a correction the event does not have: the last of the earlier requests may have made it
 *  @param idsLeft each earlier request made one event at most, so no more ids than that can be taken
 *  @returns id of the event */
export const createOnce = async (
  send: Send,
  creation: Creation,
  body: Body,
  query: Query | undefined,
  { look, lacks }: Seen,
  idsLeft = creation.tried.length,
): Promise<string> => {
  const { id, calendarId, tried } = creation;
  let taken: unknown;
  try {
    await send(calendarId, "POST", "", query, { ...body, id });
    return id;
  } catch (e) {
    if (toAppError(e).status !== 409) throw e;
    taken = e;
  }
  const found = look();
  const made = await madeBefore(send, creation);
  if (!made) {
    if (!idsLeft) throw taken;
    const next = { ...creation, id: nextId(id) };
    // the next save, and the queue, are to go by the id it has now
    return createOnce(send, next, body, query, { look, lacks }, idsLeft - 1).catch((e: unknown) => {
      throw withProgress(e, { creation: next, ...toAppError(e).draft });
    });
  }
  const changed = lacks(made, changedSince(tried, body));
  if (Object.keys(changed).length) {
    await send(calendarId, "PATCH", `/${id}`, "conferenceData" in changed ? { conferenceDataVersion: "1", ...query } : query, changed);
  } else found(made);
  return id;
};

/** The event of an earlier save is not wanted any more; it may never have been made */
export const removeCreated = async (send: Send, creation: Creation, query?: Query, idsLeft = creation.tried.length): Promise<void> => {
  try {
    await send(creation.calendarId, "DELETE", `/${creation.id}`, query);
  } catch (e) {
    const { status } = toAppError(e);
    if (status !== 404 && status !== 410) throw e;
    if (idsLeft > 1) return removeCreated(send, { ...creation, id: nextId(creation.id) }, query, idsLeft - 1);
  }
};
