import { describe, expect, it } from "vitest";
import { normalizeInput } from "./quick-core";

describe("normalizeInput", () => {
  it("drops what a copied phrase holds unseen, in any language", () => {
    expect(normalizeInput("\ufeff내일 7시 #\u2060업무 @\u200b강남")).toBe("내일 7시 #업무 @강남");
    expect(normalizeInput("to\u00admorrow \u200e7pm\u200f \u202agym\u202e \u2066a\u2069\u061c")).toBe("tomorrow 7pm gym a");
  });

  it("keeps the joiners of Hindi letters and of emoji", () => {
    expect(normalizeInput("क्\u200dष 👨\u200d👩\u200d👧 نمی\u200cخواهم")).toBe("क्\u200dष 👨\u200d👩\u200d👧 نمی\u200cخواهم");
  });

  it("turns digits of other scripts into 0–9", () => {
    expect(normalizeInput("٧:٣٠")).toBe("7:30"); // Arabic
    expect(normalizeInput("۱۲")).toBe("12"); // Persian
    expect(normalizeInput("१०:१५")).toBe("10:15"); // Devanagari
    expect(normalizeInput("৯টা")).toBe("9টা"); // Bengali
    expect(normalizeInput("１９：００")).toBe("19:00"); // full-width
  });

  it("keeps letters and ordinary text", () => {
    expect(normalizeInput("завтра 19:00 #работа")).toBe("завтра 19:00 #работа");
    expect(normalizeInput("＃仕事　＠渋谷")).toBe("#仕事 @渋谷");
  });
});
