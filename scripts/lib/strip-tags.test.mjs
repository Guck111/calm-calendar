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

  it("drops the opening bracket of an unclosed tag", () => {
    expect(stripTags("text <script")).toBe("text script");
    expect(stripTags("text </b")).toBe("text /b");
    expect(stripTags("text <<script")).toBe("text script");
    expect(stripTags("text <SCRIPT, <!-- or <?php")).toBe("text SCRIPT, !-- or ?php");
  });

  it("removes tags in capitals, comments and processing instructions", () => {
    expect(stripTags("<B>Yes</B> <!-- note -->always<?php echo 1 ?>")).toBe("Yes always");
  });

  it("keeps a lone angle bracket of the text", () => {
    expect(stripTags("Open Settings > Sync")).toBe("Open Settings > Sync");
    expect(stripTags("a < b, b > c")).toBe("a < b, b > c");
  });

  it("keeps text without tags as it is", () => {
    expect(stripTags("Is it free? Yes & always.")).toBe("Is it free? Yes & always.");
  });
});
