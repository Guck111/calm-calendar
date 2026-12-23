// The mutants no test can tell from the code, and that a "Stryker disable" comment would hide together with a caught
// one on the same line: allowed-mutants.json. An entry knows its mutant by the code, not by the file or the line number,
// so it moves with the code; "in" names the function around when the line alone does not say which place is meant.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ALLOWED = "scripts/allowed-mutants.json";

const flat = (code) => code.replace(/\s+/g, " ").trim();

const DECLARATION = /^(?:export )?(?:default )?(?:async )?(?:const|let|class|function\*?) ([\w$]+)/;

/** the name declared at the start of the nearest line up from this one */
const nameAround = (lines, index) => lines.slice(0, index + 1).findLast((line) => DECLARATION.test(line))?.match(DECLARATION)[1];

const placeOf = ({ mutatorName, replacement, location: { start, end } }, source) => {
  const lines = source.split(/\r?\n/);
  const code = lines.slice(start.line - 1, end.line);
  code[code.length - 1] = code.at(-1).slice(0, end.column - 1);
  code[0] = code[0].slice(start.column - 1);
  return {
    line: flat(lines[start.line - 1]),
    mutator: mutatorName,
    original: flat(code.join("\n")),
    replacement: flat(replacement),
    in: nameAround(lines, start.line - 1),
  };
};

const isAt = (entry, place) => entry.line === place.line && (entry.in === undefined || entry.in === place.in);

const allows = (entry, place) => isAt(entry, place) && ["mutator", "original", "replacement"].every((key) => entry[key] === place[key]);

export const readAllowed = (root) => (existsSync(join(root, ALLOWED)) ? JSON.parse(readFileSync(join(root, ALLOWED), "utf8")) : []);

/** Says of one survivor after another whether the list allows it: each entry only as many times as it says */
export function allowance(entries) {
  const left = new Map(entries.map((entry) => [entry, entry.times]));
  return (mutant, source) => {
    if (entries.length === 0) return false;
    const place = placeOf(mutant, source);
    const entry = entries.find((one) => left.get(one) > 0 && allows(one, place));
    if (entry) left.set(entry, left.get(entry) - 1);
    return entry !== undefined;
  };
}

/** what makes two entries the same: everything but the times and the reason */
const keyOf = ({ line, mutator, original, replacement, in: name }) => JSON.stringify([line, mutator, original, replacement, name]);

const nameOf = ({ mutator, line }) => `${mutator} in "${line}"`;

/** The entries that say too little, or no longer fit the code in `root` */
export function allowedProblems(root) {
  const entries = readAllowed(root);
  if (entries.length === 0) return [];
  const wanted = new Set(entries.map(({ line }) => line));
  const places = readdirSync(join(root, "src"), { recursive: true })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .flatMap((file) => {
      const lines = readFileSync(join(root, "src", file), "utf8").split(/\r?\n/);
      return lines.flatMap((line, i) => (wanted.has(flat(line)) ? [{ line: flat(line), in: nameAround(lines, i), codeFromHere: flat(lines.slice(i).join("\n")) }] : []));
    });
  const startsIn = ({ line, codeFromHere }, original) => {
    const start = codeFromHere.indexOf(original);
    return start >= 0 && start < line.length;
  };
  return entries.flatMap((entry, i) => {
    const problem = (text) => [`${ALLOWED}: ${nameOf(entry)}${text}`];
    if (!entry.why?.trim() || !Number.isInteger(entry.times) || entry.times < 1) return problem(' needs "why" and "times", a whole number');
    if (entries.findIndex((one) => keyOf(one) === keyOf(entry)) < i) return problem(': the same entry twice, one with "times" says it');
    const found = places.filter((place) => isAt(entry, place));
    if (found.length === 0) return problem(": no such line in the code any more, take it off");
    if (!found.some((place) => startsIn(place, entry.original))) return problem(`: the line has no "${entry.original}" any more, take it off`);
    return found.length > entry.times ? problem(`: the line is in the code ${found.length} times, name the function around it with "in"`) : [];
  });
}

/** What the new list allows and the old one does not */
export function allowedGrowth(now, before) {
  const times = new Map(before.map((entry) => [keyOf(entry), entry.times]));
  return now.filter((entry) => entry.times > (times.get(keyOf(entry)) ?? 0)).map(nameOf);
}
