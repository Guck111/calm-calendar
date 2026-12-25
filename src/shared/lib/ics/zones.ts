// The file's own time zones (VTIMEZONE).
import { firstIndex } from "./first-index";
import { append, type Line, listTimes, unescapeText } from "./lines";
import { type IcsRule, parseRule, ruleStarts } from "./rule";
import type { Steps } from "./rule-days";
import { type CustomZone, DAY_MS, dayNumber, type IcsTime, parseTime, timeAt, wallStamp } from "./time";

type Observance = { start: IcsTime; from: number; to: number; rule?: IcsRule; rdates: IcsTime[] };
type Transition = { instant: number; from: number; to: number };

/** steps for the rules of all the time zones of a file: a zone described from 1601, as Outlook does, takes 2,400 */
const MAX_STEPS = 200_000;
/** the clock changes are counted up to this day, later the clock stays as it is */
const LAST_DAY = dayNumber(2200, 1, 1);
/** real time zones have a few offsets and, with their whole history listed, a few hundred changes */
const MAX_OFFSETS = 50;
const MAX_CHANGES = 1000;

const parseOffset = (value: string): number | undefined => {
  const parts = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!parts) return undefined;
  // Stryker disable next-line StringLiteral: an empty text counts as zero too
  const [, sign, h, m, s = "0"] = parts;
  if (+h > 23 || +m > 59 || +s > 59) return undefined;
  return (sign === "-" ? -1 : 1) * ((+h * 60 + +m) * 60 + +s) * 1000;
};

const offsetsOf = (observances: Observance[]): Set<number> => new Set(observances.flatMap(({ from, to }) => [from, to]));

const isUsable = (observances: Observance[]): boolean => {
  const changes = observances.reduce((sum, { rdates }) => sum + 1 + rdates.length, 0);
  return changes >= 1 && changes <= MAX_CHANGES && offsetsOf(observances).size <= MAX_OFFSETS;
};

/** Every change of the clock, in order */
const transitionsOf = (observances: Observance[], steps: Steps): Transition[] =>
  observances.flatMap(({ start, rdates, rule, from, to }) => {
    const until = rule?.until?.utc ? timeAt(rule.until, new Date(wallStamp(rule.until) + from)) : rule?.until;
    const repeats = rule ? ruleStarts({ ...start, utc: true }, { ...rule, until }, -Infinity, LAST_DAY, steps) : [];
    // The transition time is given by the clock before the offset change.
    return [start, ...rdates, ...repeats].map((time) => ({ instant: wallStamp(time) - from, from, to }));
  }).sort((a, b) => a.instant - b.instant);

const customTimeZone = (observances: Observance[], steps: Steps): CustomZone => {
  const offsets = offsetsOf(observances);
  let counted: Transition[] | undefined;
  // files describe zones that none of their events uses: counted when first needed
  const changes = () => (counted ??= transitionsOf(observances, steps));
  const offsetAt = (instant: number): number => {
    const transitions = changes();
    const next = firstIndex(transitions.length, (i) => transitions[i].instant > instant);
    return next ? transitions[next - 1].to : transitions[0].from;
  };
  /** the change whose skipped hour holds this wall time: no offset is longer than a day */
  const gapAt = (wall: number): Transition | undefined => {
    const transitions = changes();
    for (let i = firstIndex(transitions.length, (n) => transitions[n].instant > wall - DAY_MS); i < transitions.length; i++) {
      const { instant, from, to } = transitions[i];
      if (instant > wall + DAY_MS) return undefined;
      if (wall >= instant + from && wall < instant + to) return transitions[i];
    }
    return undefined;
  };
  return {
    offsetAt,
    fromWall: (wall) => {
      let first = Infinity;
      for (const offset of offsets) {
        const at = wall - offset;
        if (offsetAt(at) === offset) first = Math.min(first, at);
      }
      return Number.isFinite(first) ? first : wall - (gapAt(wall)?.from ?? offsetAt(wall));
    },
  };
};

export const readZones = (lines: Line[]): Map<string, CustomZone> => {
  const zones = new Map<string, CustomZone>();
  const steps = { left: MAX_STEPS };
  let zone: { id?: string; observances: Observance[] } | undefined;
  let current: (Partial<Observance> & Pick<Observance, "rdates">) | undefined;
  for (const line of lines) {
    const component = line.value.toUpperCase();
    if (line.name === "BEGIN" && component === "VTIMEZONE") {
      zone = { observances: [] };
    } else if (!zone) {
      continue;
    } else if (line.name === "END" && component === "VTIMEZONE") {
      if (zone.id && isUsable(zone.observances)) zones.set(zone.id, customTimeZone(zone.observances, steps));
      zone = undefined;
      current = undefined;
    } else if (line.name === "BEGIN" && (component === "STANDARD" || component === "DAYLIGHT")) {
      current = { rdates: [] };
    } else if (line.name === "END" && (component === "STANDARD" || component === "DAYLIGHT")) {
      if (current?.start?.time && current.from !== undefined && current.to !== undefined) {
        zone.observances.push({ ...current, start: current.start, from: current.from, to: current.to });
      }
      current = undefined;
    } else if (current) {
      switch (line.name) {
        case "DTSTART": current.start = parseTime(line.value) ?? undefined; break;
        case "TZOFFSETFROM": current.from = parseOffset(line.value); break;
        case "TZOFFSETTO": current.to = parseOffset(line.value); break;
        case "RRULE": current.rule = parseRule(line.value) ?? undefined; break;
        case "RDATE": append(current.rdates, listTimes(line)); break;
      }
    } else if (line.name === "TZID") {
      zone.id = unescapeText(line.value.trim());
    }
  }
  return zones;
};
