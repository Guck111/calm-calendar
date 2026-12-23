// The file's own time zones (VTIMEZONE).
import { type Line, listTimes, unescapeText } from "./lines";
import { type IcsRule, parseRule, ruleStarts } from "./rule";
import { type CustomZone, dayNumber, type IcsTime, parseTime, timeAt, wallStamp } from "./time";

type Observance = { start: IcsTime; from: number; to: number; rule?: IcsRule; rdates: IcsTime[] };
type Transition = { instant: number; from: number; to: number };

const parseOffset = (value: string): number | undefined => {
  const parts = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim());
  if (!parts) return undefined;
  // Stryker disable next-line StringLiteral: an empty text counts as zero too
  const [, sign, h, m, s = "0"] = parts;
  if (+h > 23 || +m > 59 || +s > 59) return undefined;
  return (sign === "-" ? -1 : 1) * ((+h * 60 + +m) * 60 + +s) * 1000;
};

const customTimeZone = (observances: Observance[]): CustomZone => {
  const offsets = new Set(observances.flatMap(({ from, to }) => [from, to]));
  const transition = (time: IcsTime, from: number, to: number): Transition =>
    ({ instant: wallStamp(time) - from, from, to });
  const transitions = observances.flatMap(({ start, rdates, from, to }) =>
    [start, ...rdates].map((time) => transition(time, from, to)));
  const sort = () => transitions.sort((a, b) => a.instant - b.instant);
  sort();

  const rules = observances.flatMap(({ start, rule, from, to }) => {
    if (!rule) return [];
    const until = rule.until?.utc ? timeAt(rule.until, new Date(wallStamp(rule.until) + from)) : rule.until;
    return [{ first: { ...start, utc: true }, rule: { ...rule, until }, from, to }];
  });
  let through = Math.min(...rules.map(({ first }) => dayNumber(first.y, first.mo, first.d))) - 1;
  const offsetAt = (instant: number): number => {
    // The transition time is given by the clock before the offset change. One year of margin covers the year boundary.
    const year = new Date(instant).getUTCFullYear();
    if (dayNumber(year + 1, 1, 1) > through) {
      const next = dayNumber(year + 2, 1, 1) - 1;
      for (const { first, rule, from, to } of rules) {
        // Stryker disable next-line ArithmeticOperator: the same change listed twice is still one change
        for (const time of ruleStarts(first, rule, through + 1, next)) transitions.push(transition(time, from, to));
      }
      through = next;
      sort();
    }
    let lo = 0;
    let hi = transitions.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (transitions[mid].instant <= instant) lo = mid + 1;
      else hi = mid;
    }
    return lo ? transitions[lo - 1].to : transitions[0].from;
  };
  return {
    offsetAt,
    fromWall: (wall) => {
      let first = Infinity;
      for (const offset of offsets) {
        const at = wall - offset;
        if (offsetAt(at) === offset) first = Math.min(first, at);
      }
      if (Number.isFinite(first)) return first;
      const gap = transitions.find(({ instant, from, to }) => wall >= instant + from && wall < instant + to);
      return wall - (gap?.from ?? offsetAt(wall));
    },
  };
};

export const readZones = (lines: Line[]): Map<string, CustomZone> => {
  const zones = new Map<string, CustomZone>();
  let zone: { id?: string; observances: Observance[] } | undefined;
  let current: (Partial<Observance> & Pick<Observance, "rdates">) | undefined;
  for (const line of lines) {
    const component = line.value.toUpperCase();
    if (line.name === "BEGIN" && component === "VTIMEZONE") {
      zone = { observances: [] };
    } else if (!zone) {
      continue;
    } else if (line.name === "END" && component === "VTIMEZONE") {
      if (zone.id && zone.observances.length) zones.set(zone.id, customTimeZone(zone.observances));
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
        case "RDATE": current.rdates.push(...listTimes(line)); break;
      }
    } else if (line.name === "TZID") {
      zone.id = unescapeText(line.value.trim());
    }
  }
  return zones;
};
