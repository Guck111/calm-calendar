import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { changedPageUrls, KEY, sitemapUrls, submission } from "./indexnow.mjs";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "site");
const ORIGIN = "https://calmcalendar.co.uk";

const SITEMAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
  <url>
    <loc>${ORIGIN}/</loc>
    <xhtml:link rel="alternate" hreflang="de" href="${ORIGIN}/de/"/>
  </url>
  <url>
    <loc>${ORIGIN}/de/</loc>
  </url>
  <url>
    <loc>${ORIGIN}/widget.html</loc>
  </url>
  <url>
    <loc>${ORIGIN}/de/widget.html</loc>
  </url>
</urlset>
`;

describe("IndexNow submission", () => {
  it("reads the page addresses of a sitemap, not its language alternates", () => {
    expect(sitemapUrls(SITEMAP)).toEqual([`${ORIGIN}/`, `${ORIGIN}/de/`, `${ORIGIN}/widget.html`, `${ORIGIN}/de/widget.html`]);
  });

  it("turns changed pages into their public addresses, a home page into its folder", () => {
    const changed = ["site/index.html", "site/de/index.html", "site/de/widget.html"];
    expect(changedPageUrls(changed, SITEMAP)).toEqual([`${ORIGIN}/`, `${ORIGIN}/de/`, `${ORIGIN}/de/widget.html`]);
  });

  it("sends nothing for styles, scripts, fonts, pictures, sources and pages missing from the sitemap", () => {
    const changed = [
      "site/styles.css", "site/site.js", "site/fonts/inter.woff2", "site/shots/day.png", "site/i18n/de.json",
      "site/templates/index.html", "site/README.md", "site/sitemap.xml", "site/gone.html", "src/app.html",
    ];
    expect(changedPageUrls(changed, SITEMAP)).toEqual([]);
  });

  it("names each page once, in the order of the sitemap, whatever the order of the changes", () => {
    expect(changedPageUrls(["site/widget.html", "site/index.html", "site/widget.html"], SITEMAP)).toEqual([`${ORIGIN}/`, `${ORIGIN}/widget.html`]);
  });

  it("tells the search engines the host, the key and where the key file lives", () => {
    expect(submission([`${ORIGIN}/`, `${ORIGIN}/de/`])).toEqual({
      host: "calmcalendar.co.uk",
      key: KEY,
      keyLocation: `${ORIGIN}/${KEY}.txt`,
      urlList: [`${ORIGIN}/`, `${ORIGIN}/de/`],
    });
  });

  it("the key is one IndexNow accepts and its file on the site holds only the key", () => {
    expect(KEY).toMatch(/^[a-zA-Z0-9-]{8,128}$/);
    expect(readFileSync(join(SITE, `${KEY}.txt`), "utf8")).toBe(KEY);
  });

  it("every address of the real sitemap is on the site of the key", () => {
    const urls = sitemapUrls(readFileSync(join(SITE, "sitemap.xml"), "utf8"));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((url) => !url.startsWith(`${ORIGIN}/`))).toEqual([]);
  });

  it("a change to every built page reaches every address of the real sitemap", () => {
    const sitemap = readFileSync(join(SITE, "sitemap.xml"), "utf8");
    const pages = readdirSync(SITE, { recursive: true }).map((file) => `site/${file.replaceAll("\\", "/")}`);
    expect(changedPageUrls(pages, sitemap)).toEqual(sitemapUrls(sitemap));
  });
});

describe("pages workflow", () => {
  const { jobs } = parse(readFileSync(join(SITE, "..", ".github", "workflows", "pages.yml"), "utf8"));

  it("publishes the key file with the site", () => {
    const collect = jobs.build.steps.find((step) => step.name === "Collect site files");
    expect(collect.run).toContain("site/*.txt ");
  });

  it("tells IndexNow only after the deploy, so the search engines find the new pages", () => {
    expect(jobs.indexnow.needs).toBe("deploy");
  });
});
