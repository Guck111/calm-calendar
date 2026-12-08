// Checks the built website pages (site/**/index.html): run `node scripts/build-site.mjs` after changing the site; CI fails when it was not run.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { releasesOf } from "./lib/changelog.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const STORE_URL = "https://apps.microsoft.com/detail/9N5HZ8P1QRMW";
const LANGS = ["en", "es", "pt", "fr", "de", "ru", "uk", "be", "zh", "ja", "hi", "bn", "ar"];

const pageOf = (lang, name) => readFileSync(join(SITE, lang === "en" ? "" : lang, name), "utf8");
const home = (lang) => pageOf(lang, "index.html");
const app = (html) =>
  JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]).find(
    (item) => item["@type"] === "SoftwareApplication",
  );

describe("website home page", () => {
  it.each(LANGS)("%s: the structured data names the Store page as the place to install", (lang) => {
    expect(app(home(lang)).installUrl).toBe(STORE_URL);
  });

  it.each(LANGS)("%s: the Store button leads to the same Store page", (lang) => {
    expect(home(lang)).toContain(`<a class="btn btn-primary" href="${STORE_URL}?cid=website">`);
  });

  it.each(LANGS)("%s: under the buttons, the winget command installs the same Store app, left to right in every language", (lang) => {
    const strings = JSON.parse(readFileSync(join(SITE, "i18n", `${lang}.json`), "utf8"));
    const line = `<p class="cta-terminal">${strings.cta_terminal} <code dir="ltr" translate="no">winget install ${STORE_URL.split("/").pop()}</code></p>`;
    const page = home(lang);
    const afterButtons = page.slice(page.indexOf("</div>", page.indexOf('<div class="cta">')) + "</div>".length).trimStart();
    expect(afterButtons.slice(0, line.length)).toBe(line);
  });

  it("the installers on GitHub stay as the download link", () => {
    expect(app(home("en")).downloadUrl).toBe("https://github.com/Guck111/calm-calendar/releases/latest");
  });
});

describe("website: Telegram channel", () => {
  const LINK = `<li><a href="https://t.me/calmcalendar">Telegram</a></li>`;

  it.each(LANGS)("%s: the footer of the home page, the policy and the terms links to its open address, where the posts read without Telegram", (lang) => {
    for (const name of ["index.html", "privacy.html", "terms.html"]) expect(pageOf(lang, name)).toContain(LINK);
  });

  it("the footer of What's new links to it too", () => {
    expect(pageOf("en", "whats-new.html")).toContain(LINK);
  });
});

describe("website: What's new", () => {
  const page = readFileSync(join(SITE, "whats-new.html"), "utf8");
  const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const appVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;

  it("has every released version of CHANGELOG.md, newest first", () => {
    const anchors = [...page.matchAll(/<section class="release" id="v([\d.]+)">/g)].map((m) => m[1]);
    expect(anchors).toEqual(releasesOf(changelog).map((r) => r.version));
    expect(anchors.length).toBeGreaterThan(10);
  });

  it("has the section that the link in the app's Settings points to", () => {
    expect(page).toContain(`<section class="release" id="v${appVersion}">`);
  });

  it("says nothing about what is not released yet", () => {
    expect(page).not.toContain("Unreleased");
  });

  it("the changelog keeps web addresses out of plain text: the page would show one as text, not as a link", () => {
    expect(changelog.replace(/`[^`]*`/g, "")).not.toMatch(/https?:\/\//);
  });

  it.each(LANGS)("%s: the home page links to it from the footer", (lang) => {
    expect(home(lang)).toContain(`<a href="${lang === "en" ? "" : "../"}whats-new.html" hreflang="en">`);
  });

  it("is in the sitemap", () => {
    expect(readFileSync(join(SITE, "sitemap.xml"), "utf8")).toContain("<loc>https://calmcalendar.co.uk/whats-new.html</loc>");
  });
});

describe("website: visit counter", () => {
  const BEACON = `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "61fef65b4cf44034bb3ba2fd8c5cfca5"}'></script>`;
  const pages = [
    ...LANGS.flatMap((lang) => ["index.html", "privacy.html", "terms.html"].map((file) => join(lang === "en" ? "" : lang, file))),
    "whats-new.html",
  ];

  it.each(pages)("%s loads the Cloudflare Web Analytics beacon once, as the last thing in the body", (page) => {
    const html = readFileSync(join(SITE, page), "utf8");
    expect(html.match(/<script[^>]*cloudflareinsights[^>]*><\/script>/g)).toEqual([BEACON]);
    expect(html.slice(html.indexOf(BEACON) + BEACON.length).replace(/\s+/g, "")).toBe("</body></html>");
  });

  it.each(LANGS)("%s: the privacy policy says how the website counts visits", (lang) => {
    const policy = readFileSync(join(SITE, lang === "en" ? "" : lang, "privacy.html"), "utf8");
    expect(policy).toContain('<h2 id="website">');
    expect(policy).toContain('<a href="#website">');
    expect(policy).toContain("Cloudflare Web Analytics");
  });

  it("no page loads any other script from another site", () => {
    for (const page of pages) {
      const html = readFileSync(join(SITE, page), "utf8");
      const sources = [...html.matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/g)].map((m) => m[1]);
      expect(sources, page).toEqual(["https://static.cloudflareinsights.com/beacon.min.js"]);
    }
  });
});

describe("website: privacy policy", () => {
  it.each(LANGS)("%s: the privacy policy links GitHub's privacy statement, as GitHub serves the installers and their updates", (lang) => {
    const policy = readFileSync(join(SITE, lang === "en" ? "" : lang, "privacy.html"), "utf8");
    expect(policy).toContain('<a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">');
  });
});
