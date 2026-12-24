import { describe, expect, it } from "vitest";
import globalRaw from "./global.css?raw";
import stylesRaw from "./styles.css?raw";
import scheduleRaw from "@/ui/ScheduleView.module.css?raw";
import taskChipRaw from "@/ui/TaskChip.module.css?raw";

const declarations = (raw: string, selector: string): Map<string, string> => {
  const css = raw.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  return new Map(
    [...body.matchAll(/([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.replace(/\s+/g, " ")]),
  );
};

const classic = declarations(globalRaw, ":root");
const calm = declarations(stylesRaw, ':root[data-style="calm"],\n[data-style-preview="calm"]');

// the schedule is not drawn: Calm builds it from the month's day number and event lines
const CALM: Record<string, string> = {
  "--schedule-date-height": "var(--month-num-height)",
  "--schedule-date-pad": "var(--month-num-pad)",
  "--schedule-date-size": "var(--month-num-size)",
  "--schedule-date-weight": "var(--month-num-weight)",
  "--schedule-date-fg": "var(--text)",
  "--schedule-date-hover": "var(--month-num-hover)",
  "--schedule-line-height": "var(--month-line)",
  "--schedule-line-pad": "0 6px",
  "--schedule-line-gap": "var(--month-line-gap)",
  "--schedule-line-radius": "var(--month-line-radius)",
  "--schedule-line-size": "var(--month-line-size)",
  "--schedule-title-weight": "var(--month-line-weight)",
  "--schedule-mark-col": "14px",
  "--schedule-dot": "7px",
  "--schedule-tick": "14px",
  "--schedule-hover-mix": "var(--month-line-hover-mix)",
  "--schedule-hover-base": "var(--month-line-hover-base)",
};

// the look the schedule had before the knobs
const CLASSIC: Record<string, string> = {
  "--schedule-date-height": "auto",
  "--schedule-date-pad": "4px 8px",
  "--schedule-date-size": "13px",
  "--schedule-date-weight": "inherit",
  "--schedule-date-fg": "var(--text-2)",
  "--schedule-date-hover": "var(--surface-2)",
  "--schedule-line-height": "auto",
  "--schedule-line-pad": "5px 8px",
  "--schedule-line-gap": "10px",
  "--schedule-line-radius": "6px",
  "--schedule-line-size": "13px",
  "--schedule-title-weight": "500",
  "--schedule-mark-col": "10px",
  "--schedule-time-col": "120px",
  "--schedule-dot": "10px",
  "--schedule-tick": "12px",
  "--schedule-hover-mix": "18%",
  "--schedule-hover-base": "var(--surface)",
};

const pick = (from: Map<string, string>, names: string[]) => Object.fromEntries(names.map((name) => [name, from.get(name)]));

describe("the schedule look", () => {
  it("Calm takes its values from the month", () => {
    expect(pick(calm, Object.keys(CALM))).toEqual(CALM);
  });

  it("Classic keeps the look the schedule had before", () => {
    expect(pick(classic, Object.keys(CLASSIC))).toEqual(CLASSIC);
  });

  it("every schedule knob the views use is defined for Classic", () => {
    const css = scheduleRaw + taskChipRaw;
    const used = new Set([...css.matchAll(/var\((--schedule-[\w-]+)\)/g)].map(([, name]) => name));
    expect([...used].filter((name) => !classic.has(name))).toEqual([]);
    expect([...used].sort()).toEqual(Object.keys(CLASSIC).sort());
  });

  it("the day label keeps inside its column even in the widest language and font", () => {
    expect(declarations(scheduleRaw, ".day").get("grid-template-columns")).toBe("164px minmax(0, 1fr)");
    const date = declarations(scheduleRaw, ".date");
    expect(date.get("max-width")).toBe("100%");
    expect(date.get("overflow")).toBe("hidden");
  });
});
