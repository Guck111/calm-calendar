import { describe, expect, it } from "vitest";
import { stripTags } from "./strip-tags.mjs";

describe("stripTags: plain text of a dictionary string for structured data", () => {
  it("keeps the text of simple tags", () => {
    expect(stripTags('Open <a href="https://example.com">the page</a> and <b>sign in</b>.')).toBe("Open the page and sign in.");
  });

  it("leaves no script tag when tags are nested in each other", () => {
    expect(stripTags("<scr<script>ipt>alert(1)</script>")).toBe("alert(1)");
  });

  it("leaves no angle brackets from deeply nested tags", () => {
    expect(stripTags("<<<b>b>b>text</<b>b>")).toBe("text");
  });

  it("drops the brackets of broken tags", () => {
    expect(stripTags("text <script")).toBe("text script");
    expect(stripTags("text script>")).toBe("text script");
  });

  it("keeps text without tags as it is", () => {
    expect(stripTags("Is it free? Yes & always.")).toBe("Is it free? Yes & always.");
  });
});
