import { beforeAll, describe, expect, it } from "vitest";
import { loadSeries } from "../../../src/shared/api/calendar";
import { createSeries, testCalendars } from "../kit";
import { failureUnlessLimited } from "../limits";

const recurrence = ["RRULE:FREQ=WEEKLY;COUNT=2"];

let primary: string;
beforeAll(async () => {
  ({ primary } = await testCalendars());
});

const created = (title: string) => createSeries(primary, { start: "2027-01-06T09:00", recurrence, title });

describe("checks for the fake Google", () => {
  it.each(["plain", "with (brackets) > 1+1?"])("%s", async (title) => {
    const series = await created(title);
    expect((await loadSeries(series.ref, series.id)).recurrence).toEqual(recurrence);
  });

  it("refusal lost on the way", async () => {
    const series = await created("refusal lost on the way");
    const shown = await loadSeries(series.ref, series.id).catch(() => undefined);
    expect(shown?.recurrence).toEqual(recurrence);
  });

  it("another refusal expected", async () => {
    const series = await created("another refusal expected");
    const saved = loadSeries(series.ref, series.id).then(() => {
      throw { kind: "series_changed", message: "cut elsewhere" };
    });
    expect(await failureUnlessLimited(saved)).toMatchObject({ kind: "series_changed" });
  });
});
