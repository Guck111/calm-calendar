import { describe, expect, it } from "vitest";
import { teamCalendarOf } from "./team";

const owned = (id: string, summary: string) => ({ id, summary, accessRole: "owner" });

describe("the team calendar of a live check account", () => {
  it("finds the owned calendar named Calm test team", () => {
    expect(teamCalendarOf([{ id: "a@test", primary: true, accessRole: "owner" }, owned("t1", "Calm test team")])).toBe("t1");
  });

  it("finds an owned calendar whose name carries a number", () => {
    expect(teamCalendarOf([owned("t2", "Calm test team 2")])).toBe("t2");
    expect(teamCalendarOf([owned("t17", "Calm test team 17")])).toBe("t17");
  });

  it("skips a matching calendar the account only writes to", () => {
    expect(teamCalendarOf([{ id: "shared", summary: "Calm test team", accessRole: "writer" }, owned("own", "Calm test team 2")])).toBe("own");
  });

  it("skips names that only look alike", () => {
    const lookalikes = ["Calm test team copy", "Calm test team2", "My Calm test team", "calm test team", "Calm test team 2 old", "Calm test team -1"];
    expect(teamCalendarOf(lookalikes.map((name, n) => owned(`x${n}`, name)))).toBeUndefined();
  });

  it("finds nothing in a list without a team calendar", () => {
    expect(teamCalendarOf([{ id: "a@test", primary: true, accessRole: "owner" }, { id: "nameless", accessRole: "owner" }])).toBeUndefined();
  });

  it("of several owned matches takes the plain name, then the smallest number, whatever the list order", () => {
    const list = [owned("t10", "Calm test team 10"), owned("t3", "Calm test team 3"), owned("t0", "Calm test team"), owned("t2", "Calm test team 2")];
    expect(teamCalendarOf(list)).toBe("t0");
    expect(teamCalendarOf(list.slice(0, 2))).toBe("t3");
    expect(teamCalendarOf([...list].reverse().filter((c) => c.id !== "t0"))).toBe("t2");
  });

  it("takes the plain name over a number zero, whatever the ids", () => {
    expect(teamCalendarOf([owned("a", "Calm test team 0"), owned("z", "Calm test team")])).toBe("z");
  });

  it("of two owned calendars with one name takes the smaller id, whatever the list order", () => {
    const list = [owned("b", "Calm test team 2"), owned("a", "Calm test team 2")];
    expect(teamCalendarOf(list)).toBe("a");
    expect(teamCalendarOf([...list].reverse())).toBe("a");
  });
});
