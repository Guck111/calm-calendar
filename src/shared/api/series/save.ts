// Saves "This and following": the requests of a plan (plan.ts), and how each step is taken back.
import { isTransient, toAppError } from "@/shared/api/bridge";
import { fromOf, type Write } from "@/shared/api/changes";
import { answerLost, removeCreated, type Send, withProgress } from "@/shared/api/create-once";
import { createFromDraft } from "@/shared/api/event-create";
import { alreadyGone, getEvent, invite, notify, notifyOfChange, one } from "@/shared/api/event-requests";
import { bodyBaseline, changedFields, cleanAttendee, draftToBody, type FullEvent, instant, organizesIt } from "@/shared/api/google-events";
import { addressOf, answered, answerOf, answersOf, differs } from "@/shared/api/guest-lists";
import { eventKey } from "@/shared/api/ref";
import { notInGoogle, sameRule } from "@/shared/api/repeated-save";
import type { AppError, Attendee, DayAnswers, EventDraft, EventTime } from "@/shared/api/types";
import { noteSeriesChange, splitInQueue } from "@/shared/api/write-queue";
import { t } from "@/shared/i18n";
import { withDeleted } from "./hidden-days";
import { type CarriedDay, deletedOf, type FollowingPlan, hasCount, isMovedFrom, noOccurrenceFrom, needsRepeatChosen, planFollowing, recurrenceEdited, ruleLines, sameLines, seriesZone, splitPoint, trimBefore } from "./plan";
import { changedDaysFrom, countBeforeDay, countFromGoogle, dayAfterChanges, lastOf, NO_OCCURRENCE, occurrenceAt, ruleOccurrences, seriesIfSeen, unlessGone } from "./read";

const PAUSES_BEFORE_RETRY = [1000, 2000, 4000, 8000];

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const withRetries = async <T>(attempt: () => Promise<T>, pauses = PAUSES_BEFORE_RETRY): Promise<T> => {
  try {
    return await attempt();
  } catch (e) {
    if (!pauses.length || !isTransient(toAppError(e))) throw e;
    await pause(pauses[0]);
    return withRetries(attempt, pauses.slice(1));
  }
};

/** guests with a Google account see a change in their calendar; others only by email */
const emailOutsideGoogle = { sendUpdates: "externalOnly" };

/** @returns the changed day in the new series; undefined when it has none */
const carryDay = async (send: Send, calendarId: string, seriesId: string, { original, patch }: CarriedDay): Promise<FullEvent | undefined> => {
  const day = await occurrenceAt(calendarId, seriesId, instant(original) as Date);
  if (day) await send(calendarId, "PATCH", one(day.id), { ...emailOutsideGoogle, conferenceDataVersion: "1", supportsAttachments: "true" }, patch);
  return day;
};

/** only the answers go back, of the guests the day still shows with the series' answer: the day's guests stay as
 *  Google has them, a guest who answered again keeps that answer, and no one gets an email */
const answerAgain = async (send: Send, calendarId: string, { id, guests, series }: DayAnswers): Promise<void> => {
  const day = await getEvent(calendarId, id);
  if (day.status === "cancelled") return;
  const now = (day.attendees ?? []).map(cleanAttendee);
  const answers = answersOf(guests);
  const toSeries = answersOf(series);
  const back = now.map((a) => (toSeries.has(addressOf(a)) && !differs(answerOf(a), toSeries.get(addressOf(a))) ? answered(a, answers) : a));
  if (JSON.stringify(back) !== JSON.stringify(now)) await send(calendarId, "PATCH", one(id), { sendUpdates: "none" }, { attendees: back });
};

/** the days an earlier save did not give back go first: Google already shows them answered as the series. A day Google
 *  no longer has, or cancelled with the series' change (as when the series' time changes), has nothing to give back. A
 *  day that fails otherwise is left to the next save, with the ones after it and what this save already sent */
export const giveAnswersBack = async (send: Send, calendarId: string, draft: EventDraft, days: DayAnswers[], sent: Partial<EventDraft>): Promise<void> => {
  const all = [...(draft.answersBack ?? []), ...days];
  for (const [i, day] of all.entries()) {
    await withRetries(() => answerAgain(send, calendarId, day)).catch((e: unknown) => {
      if (alreadyGone(toAppError(e))) return;
      throw withProgress(e, { answersBack: all.slice(i), ...sent }, t.errors.answersNotBack);
    });
  }
};

/** a time as an event has it: a request empties the fields it does not use, and a deletion saved with one is not read again */
const asPlanned = ({ date, dateTime, timeZone }: EventTime): EventTime => (date ? { date } : { dateTime, timeZone });

/** the form as the series has it after a change: the next save sends only what changed since. The hidden fields stay as
 *  opened: the copies of the meeting in other accounts still wait for a changed Do not disturb mark */
const seriesSaved = (draft: EventDraft, patch: Record<string, unknown>): Partial<EventDraft> => {
  const rule = patch.recurrence as string[] | undefined;
  return {
    // Stryker disable next-line StringLiteral: any text without the mark reads as not marked
    baseline: { ...bodyBaseline(draft), extendedProperties: draft.baseline?.extendedProperties ?? "" },
    ...(rule ? { recurrence: rule, originalRecurrence: rule, recurrenceChosen: false } : {}),
    // counted from its old place, the first day would move the others once more
    ...(patch.start ? { originalStart: asPlanned(patch.start as EventTime) } : {}),
    ...(draft.addMeet ? { addMeet: undefined } : {}),
  };
};

const changeWhole = async (send: Send, calendarId: string, draft: EventDraft, master: FullEvent, plan: Extract<FollowingPlan, { kind: "series" }>): Promise<void> => {
  const patch = draft.answersBack ? notInGoogle(master, plan.patch) : plan.patch;
  if (Object.keys(patch).length) {
    await send(calendarId, "PATCH", one(master.id), { conferenceDataVersion: "1", supportsAttachments: "true", ...notifyOfChange(draft) }, patch).catch(
      (e: unknown) => {
        // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is the rule of no series
        const sentRecurrences = [...(draft.sentRecurrences ?? []), ...(patch.recurrence ? [patch.recurrence as string[]] : [])];
        throw answerLost(toAppError(e)) ? withProgress(e, { answersBack: [...(draft.answersBack ?? []), ...plan.days], sentRecurrences }) : e;
      },
    );
  }
  if (plan.placeOf) noteSeriesChange(calendarId, master.id, { placeOf: plan.placeOf });
  await giveAnswersBack(send, calendarId, draft, plan.days, seriesSaved(draft, plan.patch));
};

/** a change of the whole series after which Google gives its days other guests' answers, or forgets which ones were deleted */
const needsEveryDay = (draft: EventDraft, master: FullEvent, zone: string): boolean => {
  const edited = changedFields(draftToBody(draft), draft.baseline);
  return "attendees" in edited || ("start" in edited && isMovedFrom(master.start, draft, zone)) || recurrenceEdited(draft);
};

/** what a save reads of the series right before it
 *  @returns days: the ones changed or deleted one by one, those the plan needs; none for a split saved again, which has carried them */
const readSeries = async (draft: EventDraft, calendarId: string) => {
  // Stryker disable next-line StringLiteral: the only caller comes here with the id of the series
  const read = await getEvent(calendarId, draft.recurringEventId ?? "");
  const master = draft.splitSeries ? { ...read, recurrence: draft.splitSeries } : read;
  const zone = seriesZone(draft, master);
  const split = splitPoint(draft, master, zone);
  // Stryker disable next-line ArrayDeclaration: a line that is no rule has no count, like no lines
  const needCount = split && !recurrenceEdited(draft) && hasCount(master.recurrence ?? []);
  // Stryker disable next-line ArrayDeclaration: lines with no rule differ from a counted rule saved before either way
  const googleShowsThisRule = sameLines(ruleLines(read.recurrence ?? []), ruleLines(master.recurrence ?? []));
  const needLast = split && countFromGoogle(master, zone) && googleShowsThisRule;
  const from = split ?? (needsEveryDay(draft, master, zone) ? NO_OCCURRENCE : undefined);
  const days = from && !draft.splitSeries ? await changedDaysFrom(calendarId, master, from, zone) : [];
  const starts = needCount || needLast ? await ruleOccurrences(calendarId, master, zone) : undefined;
  const countBefore = needCount ? countBeforeDay(starts as Date[], master, zone, split as Date) : 0;
  const last = needLast ? lastOf(starts as Date[]) : undefined;
  return { master, zone, split, days, countBefore, last };
};

/** The form has another repeat, made of a rule the series does not have any more: it was given an end by a deletion, or
 *  changed on another device. A save sent again may find what an earlier one has sent. A split sent again has cut the
 *  series itself, or may have: refused now, it would leave neither the old days nor the new ones */
const isRuleChanged = (draft: EventDraft, master: FullEvent): boolean => {
  // Stryker disable next-line ArrayDeclaration: a line of no rule differs from any rule, like no lines
  const [opened, now] = [draft.originalRecurrence ?? [], master.recurrence ?? []];
  return !draft.splitSeries && recurrenceEdited(draft) && ![opened, draft.recurrence, ...(draft.sentRecurrences ?? [])].some((known) => sameRule(known, now));
};

const refuse = async (send: Send, calendarId: string, draft: EventDraft): Promise<never> => {
  const error: AppError = { kind: "series_changed", message: t.errors.seriesChanged };
  // the form is to be closed: the answers an earlier try took from the days go back first
  await giveAnswersBack(send, calendarId, draft, [], {});
  if (!draft.creation) throw error;
  // the new series an earlier try may have made is not wanted either
  await removeCreated(send, draft.creation, notify(draft));
  throw withProgress(error, { creation: undefined });
};

/** newSeries: from the first occurrence the whole series is changed instead; mayBeBack: when each day deleted from the
 *  series that may be in it again was */
export type SavedFollowing = { newSeries?: true; mayBeBack?: Date[] };

/** a save sent again after a lost answer finds the series changed and no trace of its deleted days: what the earlier one
 *  could not keep away for certain is told by the one that ends well */
export const saveFollowing = async (write: Write, draft: EventDraft): Promise<SavedFollowing> => {
  const doubts = [...(draft.mayBeBack ?? [])];
  try {
    const { newSeries } = await changeOrSplit(write, draft, doubts);
    const days = [...new Set(doubts.map((day) => Number(instant(day))))].map((day) => new Date(day));
    return { ...(newSeries ? { newSeries } : {}), ...(days.length ? { mayBeBack: days } : {}) };
  } catch (e) {
    const { draft: progress } = toAppError(e);
    // taken back whole, the split has brought no day back, and neither has the one before it
    const isUndone = progress && "creation" in progress && !progress.creation;
    throw progress && doubts.length ? withProgress(e, { ...progress, mayBeBack: isUndone ? undefined : doubts }) : e;
  }
};

const changeOrSplit = async (write: Write, draft: EventDraft, doubts: EventTime[]): Promise<SavedFollowing> => {
  const { send, goes, split: tellSplit, leaveOut } = write;
  const calendarId = draft.originalCalendarId ?? draft.calendarId;
  const { master, zone, split, days, countBefore, last } = await readSeries(draft, calendarId);
  // a deletion of this day and the later ones, sent before the save, has cut the series
  const isCutOff = split && ((master.recurrence ?? []).length === 0 || noOccurrenceFrom(master, split, zone, last));
  if (isCutOff || isRuleChanged(draft, master)) await refuse(send, calendarId, draft);
  if (needsRepeatChosen(draft, master)) throw { kind: "other", message: t.errors.repeatNotInZone, field: "repeat" } satisfies AppError;
  const plan = planFollowing(draft, master, countBefore, days, last);
  doubts.push(...plan.mayBeBack.map((day) => (day.date ? day : { dateTime: (instant(day, zone) as Date).toISOString() })));
  if (plan.kind === "series") {
    await changeWhole(send, calendarId, draft, master, plan);
    return {};
  }
  // the master event's attachments carry over to the new series; its guests are the series' ones, wherever added
  const query = { conferenceDataVersion: "1", supportsAttachments: "true", ...invite(plan.create.attendees as Attendee[] | undefined) };
  const old = { calendarId, series: master.id, from: fromOf(draft.originalStart, split as Date, zone) };
  const created = await createFromDraft(write, draft, calendarId, plan.create, query);
  const into = created.now.id;
  const repeats = (plan.create.recurrence as string[]).length > 0;
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no event
  const carried: string[] = [];
  /** the days of the new series this app has seen there, by their place: one moved far from it is not found by the time */
  const seen = new Map<number, FullEvent | undefined>();
  const dayAt = async (place: Date): Promise<FullEvent | undefined> => {
    const day = seen.get(place.getTime()) ?? (await occurrenceAt(calendarId, into, place));
    seen.set(place.getTime(), day);
    return day;
  };
  const splitDone = (): SavedFollowing => {
    splitInQueue.set(eventKey(calendarId, master.id), (split as Date).getTime());
    if (repeats) {
      tellSplit({ ...old, into });
      noteSeriesChange(calendarId, master.id, {
        from: old.from,
        into,
        find: async (original) => {
          // the old series may have been made to go on again, here or in Google: its day is its own then
          if (!(await isCut(calendarId, master.id, split as Date, zone, last))) return undefined;
          const place = plan.placeOf(original);
          return place ? dayAfterChanges(calendarId, into, place, (now) => dayAt(instant(now) as Date).catch(unlessGone)) : undefined;
        },
      });
    } else goes(old);
    carried.forEach((id) => goes({ calendarId, id }));
    return { newSeries: true };
  };
  try {
    // an event that does not repeat has no days
    for (const day of repeats ? plan.days : []) {
      const inNew = await withRetries(() => carryDay(send, calendarId, into, day));
      if (!inNew) continue;
      carried.push(day.id);
      seen.set(Number(instant(day.original)), inNew);
    }
  } catch (e) {
    throw await removeCreated(send, created.now).then(
      () => withProgress(e, { creation: undefined, splitSeries: undefined }),
      () => {
        leaveOut(calendarId, into);
        return withProgress(e, { creation: created.creation }, t.errors.seriesNotTakenBack);
      },
    );
  }
  try {
    await send(calendarId, "PATCH", one(master.id), emailOutsideGoogle, plan.truncate);
  } catch (e) {
    const shortened = await endsBeforeSplit(calendarId, master.id, split as Date, zone, last);
    if (shortened) return splitDone();
    // the old series goes on: without the new one no occurrence shows twice
    const removed = shortened === false && (await removeCreated(send, created.now).then(
      () => true,
      // Stryker disable next-line ArrowFunction: no answer is as false as false, the new series counts as left either way
      () => false,
    ));
    if (removed) throw withProgress(e, { creation: undefined, splitSeries: undefined });
    leaveOut(calendarId, into);
    // an occurrence shown twice is seen, a lost one is not: the new series stays
    throw withProgress(e, { creation: created.creation, splitSeries: withDeleted(master.recurrence as string[], organizesIt(master) ? deletedOf(days) : [], zone) }, t.errors.seriesNotConfirmed);
  }
  return splitDone();
};

const isCut = async (calendarId: string, id: string, split: Date, zone: string, last?: Date): Promise<boolean> => {
  const series = await seriesIfSeen(calendarId, id);
  // Stryker disable next-line ArrayDeclaration: a line that is no rule is never cut, so it reads as ended, like no lines
  return !series || series.status === "cancelled" || sameLines(trimBefore(series, split, zone, last), series.recurrence ?? []);
};

/** Whether the old series ends before the split; undefined when Google does not tell */
const endsBeforeSplit = (...of: Parameters<typeof isCut>): Promise<boolean | undefined> => isCut(...of).catch(() => undefined);
