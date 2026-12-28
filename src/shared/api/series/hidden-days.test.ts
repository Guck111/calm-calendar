// Where a deleted day of a series is after the series is changed: a day of the new one, nowhere, or not certain and why
import { describe, expect, it } from "vitest";
import { instant } from "@/shared/api/google-events";
import type { EventTime } from "@/shared/api/types";
import { fromZoned } from "@/shared/lib/tz";
import { counterpartIn } from "./hidden-days";

const [WARSAW, TOKYO] = ["Europe/Warsaw", "Asia/Tokyo"];
type Start = [day: string, clock?: string, zone?: string];
/** without a clock it is a whole day */
const time = ([day, clock, zone = WARSAW]: Start): EventTime => (clock ? { dateTime: fromZoned(day, clock, zone).toISOString(), timeZone: zone } : { date: day });
const moment = (at: EventTime) => at.date ?? instant(at)?.toISOString();

type Change = { rule: string; from: Start; to: Start; edited?: string; first?: Start };
const nowOf = ({ rule, from, to, edited, first = from }: Change, deleted: Start) => {
  const [oldZone, zone] = [from[2] ?? WARSAW, to[2] ?? WARSAW];
  const found = counterpartIn({
    old: { start: time(first), recurrence: [`RRULE:FREQ=${rule}`], zone: oldZone }, from: time(from),
    next: { start: time(to), recurrence: [`RRULE:FREQ=${edited ?? rule}`], zone }, isEdited: edited !== undefined,
  }).counterpart(time(deleted));
  if ("day" in found) return moment(found.day);
  return "gone" in found ? "gone" : [found.unsure, found.kept && moment(found.kept)];
};
const on = (...start: Start) => moment(time(start));

describe("a deleted day after the series is changed", () => {
  it.each<[string, Change, Start, Start]>([
    ["a series not moved: the same moment", { rule: "WEEKLY;BYDAY=MO,TU", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "08:00"] }, ["2026-11-10", "08:00"], ["2026-11-10", "08:00"]],
    ["the same in a rule the app cannot read", { rule: "WEEKLY;BYDAY=MO;BYHOUR=8,12", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "08:00"] }, ["2026-11-09", "12:00"], ["2026-11-09", "12:00"]],
    ["another time: the same date", { rule: "WEEKLY;BYDAY=MO,TU", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "09:30"] }, ["2026-11-10", "08:00"], ["2026-11-10", "09:30"]],
    ["another first day of a rule that keeps its days: the same date", { rule: "WEEKLY;BYDAY=MO,WE,FR", from: ["2026-11-02", "08:00"], to: ["2026-11-04", "08:00"] }, ["2026-11-09", "08:00"], ["2026-11-09", "08:00"]],
    ["the first day, which the rule does not have", { rule: "WEEKLY;BYDAY=TU,TH", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "09:00"] }, ["2026-11-02", "08:00"], ["2026-11-02", "09:00"]],
    ["every third day, a day later", { rule: "DAILY;INTERVAL=3", from: ["2026-11-02", "08:00"], to: ["2026-11-03", "08:00"] }, ["2026-11-08", "08:00"], ["2026-11-09", "08:00"]],
    ["every Monday to Saturday", { rule: "WEEKLY", from: ["2026-11-02", "08:00"], to: ["2026-11-07", "08:00"] }, ["2026-11-16", "08:00"], ["2026-11-21", "08:00"]],
    ["every other Monday, a week later", { rule: "WEEKLY;INTERVAL=2", from: ["2026-11-02", "08:00"], to: ["2026-11-09", "08:00"] }, ["2026-11-16", "08:00"], ["2026-11-23", "08:00"]],
    ["another zone at the same moment, when only its clock has changed by then: the same date", { rule: "DAILY", from: ["2026-11-02", "23:30", "UTC"], to: ["2026-11-02", "23:30", "Europe/London"] }, ["2027-06-11", "23:30", "UTC"], ["2027-06-11", "23:30", "Europe/London"]],
    ["the same month", { rule: "MONTHLY", from: ["2027-01-30", "08:00"], to: ["2027-01-28", "08:00"] }, ["2027-03-30", "08:00"], ["2027-03-28", "08:00"]],
    ["the same year, another month", { rule: "YEARLY", from: ["2026-11-02", "08:00"], to: ["2026-10-05", "08:00"] }, ["2027-11-02", "08:00"], ["2027-10-05", "08:00"]],
    ["from a time to all day, a day later, whatever the zone", { rule: "WEEKLY", from: ["2026-11-02", "08:00", TOKYO], to: ["2026-11-03"] }, ["2026-11-16", "08:00", TOKYO], ["2026-11-17"]],
    ["from all day to a time, a day later, whatever the zone", { rule: "WEEKLY", from: ["2026-11-02"], to: ["2026-11-03", "08:00", TOKYO] }, ["2026-11-16"], ["2026-11-17", "08:00", TOKYO]],
    ["another zone, the clock kept: the same date", { rule: "DAILY", from: ["2026-11-02", "20:00", TOKYO], to: ["2026-11-02", "20:00"] }, ["2026-11-05", "20:00", TOKYO], ["2026-11-05", "20:00"]],
    ["another zone at the same moment: the date there", { rule: "DAILY", from: ["2026-11-02", "20:00"], to: ["2026-11-03", "04:00", TOKYO] }, ["2026-11-05", "20:00"], ["2026-11-06", "04:00", TOKYO]],
    ["the repeat changed: the same date", { rule: "WEEKLY;BYDAY=MO,TU,WE,TH,FR", edited: "DAILY", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "08:00"] }, ["2026-11-12", "08:00"], ["2026-11-12", "08:00"]],
  ])("%s", (_, change, deleted, now) => {
    expect(nowOf(change, deleted)).toEqual(on(...now));
  });

  it.each<[string, Change, Start]>([
    ["a month the new day is not in", { rule: "MONTHLY", from: ["2027-01-28", "08:00"], to: ["2027-01-30", "08:00"] }, ["2027-02-28", "08:00"]],
    ["before the new start", { rule: "WEEKLY", from: ["2026-11-02", "08:00"], to: ["2026-11-24", "08:00"] }, ["2026-11-09", "08:00"]],
    ["past the new end", { rule: "WEEKLY;BYDAY=MO,WE;COUNT=3", from: ["2026-11-02", "08:00"], to: ["2026-11-01", "08:00"] }, ["2026-11-11", "08:00"]],
    ["the repeat changed to other days, the first day kept", { rule: "WEEKLY;BYDAY=MO,WE", edited: "WEEKLY;BYDAY=MO,TH", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "08:00"] }, ["2026-11-11", "08:00"]],
  ])("nowhere: %s", (_, change, deleted) => {
    expect(nowOf(change, deleted)).toBe("gone");
  });

  const [UNREAD, ZONE, NONE] = ["the app cannot read the rule", "the zone moved the days", "no one day of the new series stands for it"];
  it.each<[string, Change, Start, string, Start?]>([
    ["a rule the app cannot read, another first day: left out at its old time", { rule: "DAILY;BYDAY=MO,TU", from: ["2026-11-02", "08:00"], to: ["2026-11-03", "08:00"] }, ["2026-11-09", "08:00"], UNREAD, ["2026-11-09", "08:00"]],
    ["such a rule moved over a change of the clocks", { rule: "DAILY;BYDAY=MO,TU", from: ["2026-11-02", "08:00"], to: ["2026-10-20", "08:00"] }, ["2026-11-09", "08:00"], UNREAD, ["2026-11-09", "08:00"]],
    ["such a rule at another time", { rule: "DAILY;BYDAY=MO,TU", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "09:00"] }, ["2026-11-09", "08:00"], UNREAD],
    ["such a rule in another zone", { rule: "DAILY;BYDAY=MO,TU", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "08:00", TOKYO] }, ["2026-11-09", "08:00"], UNREAD],
    ["such a rule, now all day", { rule: "DAILY;BYDAY=MO,TU", from: ["2026-11-02", "00:00"], to: ["2026-11-02"] }, ["2026-11-09", "00:00"], UNREAD],
    ["changed to a rule the app cannot read, at another time", { rule: "DAILY", edited: "DAILY;BYDAY=MO,TU", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "09:00"] }, ["2026-11-09", "08:00"], UNREAD],
    ["another zone, date and time", { rule: "DAILY", from: ["2026-11-02", "20:00"], to: ["2026-11-03", "05:00", TOKYO] }, ["2026-11-05", "20:00"], ZONE],
    ["changed from a rule the app cannot read", { rule: "DAILY;BYDAY=MO,TU", edited: "DAILY", from: ["2026-11-02", "08:00"], to: ["2026-11-02", "08:00"] }, ["2026-11-09", "08:00"], UNREAD, ["2026-11-09", "08:00"]],
    ["every third day, four days later", { rule: "DAILY;INTERVAL=3", from: ["2026-11-02", "08:00"], to: ["2026-11-06", "08:00"] }, ["2026-11-11", "08:00"], NONE],
    ["every other Monday, more than a week later", { rule: "WEEKLY;INTERVAL=2", from: ["2026-11-02", "08:00"], to: ["2026-11-10", "08:00"] }, ["2026-11-16", "08:00"], NONE],
    ["every Monday, more than a week later", { rule: "WEEKLY", from: ["2026-11-02", "08:00"], to: ["2026-11-10", "08:00"] }, ["2026-11-16", "08:00"], NONE],
    ["two days of every other week, a week later", { rule: "WEEKLY;INTERVAL=2;BYDAY=MO,WE", from: ["2026-11-02", "08:00"], to: ["2026-11-09", "08:00"] }, ["2026-11-16", "08:00"], NONE],
    ["the first day and the days of the repeat changed", { rule: "WEEKLY", edited: "WEEKLY;BYDAY=TU,TH", from: ["2026-11-02", "08:00"], to: ["2026-11-03", "08:00"] }, ["2026-11-16", "08:00"], NONE],
    ["a month started in another one", { rule: "MONTHLY", from: ["2027-01-30", "08:00"], to: ["2027-02-02", "08:00"] }, ["2027-03-30", "08:00"], NONE],
    ["a year started in another one", { rule: "YEARLY", from: ["2026-12-31", "08:00"], to: ["2027-01-01", "08:00"] }, ["2027-12-31", "08:00"], NONE],
  ])("not certain: %s", (_, change, deleted, why, kept) => {
    expect(nowOf(change, deleted)).toEqual([why, kept && on(...kept)]);
  });
});
