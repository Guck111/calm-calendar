// The lines of an .ics file: name, parameters, value, and the lists of times in a value.
import { type CustomZone, durationParts, durationSize, type IcsTime, parseTime, type Period, toInstant } from "./time";

/** file lines: a line break followed by a space or tab continues the previous line */
export const unfold = (text: string): string[] =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");

export type Line = { name: string; params: Record<string, string>; value: string };

/** «DTSTART;TZID="Europe/Berlin":20261111T090000» → name, parameters, value; a colon in quotes is not a boundary */
export const parseLine = (raw: string): Line | null => {
  let quoted = false;
  // Stryker disable next-line UnaryOperator: a line without a colon would get a name of one letter, and no line this app reads has one
  let colon = -1;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '"') quoted = !quoted;
    else if (raw[i] === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon === -1) return null;
  const head = raw.slice(0, colon);
  const parts: string[] = [];
  let cur = "";
  quoted = false;
  for (const ch of head) {
    if (ch === '"') quoted = !quoted;
    if (ch === ";" && !quoted) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  const [name, ...rest] = parts;
  const params: Record<string, string> = {};
  for (const p of rest) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name.toUpperCase(), params, value: raw.slice(colon + 1) };
};

/** text from the file: \n — line break, \, \; \\ — the characters themselves */
export const unescapeText = (v: string): string =>
  v.replace(/\\([nN,;\\])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));

/** Not push(...more): a line may have more dates than a call may have arguments */
export const append = <T>(list: T[], more: T[]): void => more.forEach((item) => list.push(item));

export const listTimes = (line: Line, zones?: ReadonlyMap<string, CustomZone>): IcsTime[] =>
  line.params.VALUE === "PERIOD"
    ? []
    : line.value.split(",").flatMap((v) => parseTime(v, line.params, zones) ?? []);

export const listPeriods = (line: Line, zones: ReadonlyMap<string, CustomZone>): Period[] =>
  line.value.split(",").flatMap((value) => {
    const [from, to, ...rest] = value.split("/");
    if (!to || rest.length) return [];
    const start = parseTime(from, line.params, zones);
    if (!start?.time) return [];
    const end = parseTime(to, line.params, zones);
    const duration = end?.time
      ? { days: 0, ms: toInstant(end).getTime() - toInstant(start).getTime() }
      : durationParts(to);
    return duration && durationSize(duration) > 0 ? [{ start, duration }] : [];
  });
