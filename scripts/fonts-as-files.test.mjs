import { describe, expect, it } from "vitest";
import { build } from "vite";

describe("the fonts in the build", () => {
  it("are all files: the content security policy of the app refuses a font written into the styles", async () => {
    const { output } = await build({
      logLevel: "silent",
      build: { write: false, rolldownOptions: { input: "src/styles/fonts.css" } },
    });
    const styles = output.filter((file) => file.fileName.endsWith(".css")).map((file) => String(file.source)).join("");
    expect(styles.match(/url\([^)]*\.woff2/g)?.length).toBeGreaterThan(0);
    expect(styles.match(/url\(["']?data:[^,]*/g)).toBeNull();
  }, 60_000);
});
