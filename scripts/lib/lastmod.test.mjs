import { describe, expect, it } from "vitest";
import { datesOf } from "./lastmod.mjs";

describe("lastmod: the date each built page last changed", () => {
  const before = { "index.html": ["aaa", "2026-11-01"], "ru/index.html": ["bbb", "2026-11-02"], "gone.html": ["ccc", "2026-10-01"] };

  it("keeps the date of a page built the same as before, so a rebuild on another day changes nothing", () => {
    expect(datesOf(before, { "index.html": "aaa" }, "2026-12-16")["index.html"]).toEqual(["aaa", "2026-11-01"]);
  });

  it("dates a changed page today", () => {
    expect(datesOf(before, { "ru/index.html": "xyz" }, "2026-12-16")["ru/index.html"]).toEqual(["xyz", "2026-12-16"]);
  });

  it("dates a new page today", () => {
    expect(datesOf(before, { "de/index.html": "ddd" }, "2026-12-16")["de/index.html"]).toEqual(["ddd", "2026-12-16"]);
  });

  it("forgets a page that is no longer built", () => {
    expect(datesOf(before, { "index.html": "aaa" }, "2026-12-16")).not.toHaveProperty("gone.html");
  });

  it("lists the pages in the same order on every machine, by code point", () => {
    expect(Object.keys(datesOf({}, { "b.html": "1", "B.html": "2", "a.html": "3" }, "2026-12-16"))).toEqual(["B.html", "a.html", "b.html"]);
  });

  it("starts from nothing on the first build", () => {
    expect(datesOf({}, { "index.html": "aaa" }, "2026-12-16")).toEqual({ "index.html": ["aaa", "2026-12-16"] });
  });
});
