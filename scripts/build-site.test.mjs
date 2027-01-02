// Checks the built website pages (site/**/index.html): run `node scripts/build-site.mjs` after changing the site; CI fails when it was not run.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { releasesOf } from "./lib/changelog.mjs";
import { dictOf } from "../src/shared/i18n";
import { parseQuick } from "../src/shared/lib/quick";
import { isJoinable } from "../src/shared/lib/meeting";
import { countdown } from "../src/widget/countdown";
import { MAX_EVENTS, MAX_TASKS } from "../src/widget/limits";
import { DEFAULT_QUICK_HOTKEY, QUICK_HOTKEYS, hotkeyLabel } from "../src/shared/lib/hotkeys";
import { packageLetters } from "./lib/font-letters.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const STORE_URL = "https://apps.microsoft.com/detail/9N5HZ8P1QRMW";
const LANGS = ["en", "es", "pt", "fr", "de", "ru", "uk", "be", "zh", "ja", "ko", "hi", "bn", "ar"];

/** a page without the word joiners of the Korean ones, so that its texts read as in the dictionary */
const pageOf = (lang, name) => readFileSync(join(SITE, lang === "en" ? "" : lang, name), "utf8").replaceAll("\u2060", "");
const home = (lang) => pageOf(lang, "index.html");
const structuredData = (html) => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
const app = (html) => structuredData(html).find((item) => item["@type"] === "SoftwareApplication");

const GUIDE = "google-calendar-desktop.html";
// the guides built from site/templates/guide.html. shots: the screenshots each one shows, each in three palettes,
// dark and light; words: dictionary paths of the app whose words a text of the guide quotes
const GUIDES = [
  { file: "google-tasks.html", key: "gt", shots: ["tasks", "widget"], words: { gt_step_p_2: ["access.give"], gt_point_p_1: ["tasks.add"] } },
  {
    file: "multiple-accounts.html",
    key: "ma",
    shots: ["week", "overlap"],
    words: { ma_step_h_2: ["accounts.add"], ma_step_p_3: ["sidebar.signOut"], ma_point_p_2: ["accounts.alsoIn"], ma_side_text: ["accounts.conflict"], ma_a_4: ["accounts.signInAgain"] },
  },
  {
    file: "calendar-reminders.html",
    key: "cr",
    shots: ["alert"],
    words: {
      cr_step_p_2: ["welcome.autostart"],
      cr_step_p_3: ["common.settings", "settings.groupReminders"],
      cr_point_p_2: ["meeting.join", "alert.snooze", "alert.dismiss"],
      cr_point_p_3: ["remind.inQuiet"],
      cr_point_p_4: ["settings.privateNotifications"],
      cr_side_text: ["meeting.join"],
      cr_a_4: ["common.settings", "settings.groupReminders"],
    },
  },
  { file: "offline-calendar.html", key: "of", shots: ["offline"], words: { of_a_3: ["sync.retry"] } },
  {
    file: "outlook-calendar.html",
    key: "ol",
    shots: ["feeds"],
    words: { ol_step_p_2: ["common.settings", "settings.groupCalendar", "settings.feeds", "settings.feedAdd"], ol_step_p_3: ["sidebar.feeds"], ol_point_p_1: ["editor.duplicate"], ol_point_p_4: ["meeting.join"] },
  },
  { file: "quick-add.html", key: "qa", shots: ["quick-add", "quick"], words: { qa_a_4: ["sidebar.create"] } },
];
const GUIDE_FILES = GUIDES.map((guide) => guide.file);
const TRANSLATED = ["index.html", "styles.html", "widget.html", GUIDE, ...GUIDE_FILES, "privacy.html", "terms.html"];
const PAGES = [...LANGS.flatMap((lang) => TRANSLATED.map((name) => (lang === "en" ? name : `${lang}/${name}`))), "whats-new.html"];
const LANGUAGE_NAMES = ["Русский", "Українська", "Беларуская"];
const stringsOf = (lang) => JSON.parse(readFileSync(join(SITE, "i18n", `${lang}.json`), "utf8"));
const textOf = (html) => {
  const page = new JSDOM(html).window.document;
  for (const code of page.querySelectorAll("script, style")) code.remove();
  return page.documentElement.textContent;
};

const constant = (file, name) => Number(readFileSync(join(ROOT, file), "utf8").match(new RegExp(`${name} = ([\\d_]+)`))[1].replaceAll("_", ""));
const DIGIT_ZEROS = [0x660, 0x6f0, 0x966, 0x9e6];
const latinDigits = (text) =>
  text.replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef]/g, (d) => String(d.codePointAt(0) - DIGIT_ZEROS.findLast((zero) => d.codePointAt(0) >= zero)));

const FOR_GOOGLE_CALENDAR = {
  en: "for Google Calendar",
  es: "para Google Calendar",
  pt: "para o Google Agenda",
  fr: "pour Google Agenda",
  de: "für Google Kalender",
  ru: "для Google Календаря",
  uk: "для Google Календаря",
  be: "для Google Календара",
  zh: "适用于 Google 日历的",
  ja: "Google カレンダー用の",
  ko: "Google Calendar용",
  hi: "Google Calendar के लिए",
  bn: "Google Calendar-এর জন্য",
  ar: "لتقويم Google",
};
const LONGEST_TITLE = 70;
const webpSize = (file) => {
  const bytes = readFileSync(join(SITE, file));
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8X") return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)];
  if (chunk === "VP8 ") return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  const bits = bytes.readUInt32LE(21);
  return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
};
const LONGEST_DESCRIPTION = 160;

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

  it.each(LANGS)("%s: the main heading names the app and says what it is, an app for Google Calendar", (lang) => {
    const sub = stringsOf(lang).hero_h1_sub;
    expect(sub).toContain(FOR_GOOGLE_CALENDAR[lang]);
    expect(home(lang)).toContain(`<h1 id="hero-title">Calm Calendar <span class="hero-sub">${sub}</span></h1>`);
    expect(home(lang).match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it("the installers on GitHub stay as the download link", () => {
    expect(app(home("en")).downloadUrl).toBe("https://github.com/Guck111/calm-calendar/releases/latest");
  });
});

describe("website: how search engines name it", () => {
  const websites = (html) => structuredData(html).filter((item) => item["@type"] === "WebSite");

  it.each(LANGS)("%s: the titles start with our name and call the app one for Google Calendar, not Google Calendar itself", (lang) => {
    const { title, og_title } = stringsOf(lang);
    for (const text of [title, og_title]) {
      expect(text).toMatch(/^Calm Calendar ?[:：]/);
      expect(text).toContain(FOR_GOOGLE_CALENDAR[lang]);
      expect(text).toContain("Windows");
    }
  });

  it.each(LANGS)("%s: the title and the description are short enough for a search result", (lang) => {
    const { title, og_title, meta_description } = stringsOf(lang);
    expect([...title].length).toBeLessThanOrEqual(LONGEST_TITLE);
    expect([...og_title].length).toBeLessThanOrEqual(LONGEST_TITLE);
    expect([...meta_description].length).toBeLessThanOrEqual(LONGEST_DESCRIPTION);
  });

  it.each(LANGS)("%s: the text under a shared link calls it an app for Google Calendar and does not count the languages", (lang) => {
    const { og_description } = stringsOf(lang);
    expect(og_description).toContain(FOR_GOOGLE_CALENDAR[lang]);
    expect(og_description).not.toMatch(/1[34]|১[৩৪]/);
  });

  it.each(LANGS)("%s: neither the titles nor the descriptions have an em dash", (lang) => {
    const { title, og_title, og_description, meta_description } = stringsOf(lang);
    expect(title + og_title + og_description + meta_description).not.toContain("—");
  });

  it("the root home page gives the name of the site", () => {
    expect(websites(home("en"))).toEqual([
      { "@context": "https://schema.org", "@type": "WebSite", name: "Calm Calendar", alternateName: "calmcalendar.co.uk", url: "https://calmcalendar.co.uk/" },
    ]);
  });

  it.each(LANGS.filter((lang) => lang !== "en"))("%s: a home page in a folder does not: a domain has one name", (lang) => {
    expect(websites(home(lang))).toEqual([]);
  });
});

describe("website: menus", () => {
  const rootOf = (page) => (page.includes("/") ? "../" : "");
  const hrefs = (html, selector) => [...new JSDOM(html).window.document.querySelectorAll(`${selector} a`)].map((link) => link.getAttribute("href"));

  it.each(PAGES)("%s: the header leads to the features, the widget, the styles, What's new and the Store, and leaves the policy and the terms to the footer", (page) => {
    const html = readFileSync(join(SITE, page), "utf8");
    expect(hrefs(html, ".site-nav")).toEqual(["./#features", "widget.html", "styles.html", `${rootOf(page)}whats-new.html`, `${STORE_URL}?cid=website-nav`]);
    expect(hrefs(html, ".site-footer")).toEqual(expect.arrayContaining(["privacy.html", "terms.html"]));
  });

  it.each(PAGES)("%s: the footer lists every guide", (page) => {
    const html = readFileSync(join(SITE, page), "utf8");
    expect(hrefs(html, ".site-footer .guide-links")).toEqual([GUIDE, ...GUIDE_FILES]);
  });

  it.each(LANGS)("%s: the menus name the guides in the language of the page", (lang) => {
    const strings = stringsOf(lang);
    const footer = new JSDOM(home(lang)).window.document.querySelector(".site-footer .guide-links");
    expect(footer.getAttribute("aria-label")).toBe(strings.nav_guides_aria);
    expect([...footer.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["gd", ...GUIDES.map((guide) => guide.key)].map((key) => strings[`${key}_nav`]));
  });
});

describe("website: the widget and the styles", () => {
  it.each(LANGS)("%s: the widget page leads to the styles it follows, and the styles page back to the widget", (lang) => {
    const strings = stringsOf(lang);
    expect(pageOf(lang, "widget.html")).toContain(`<a class="btn btn-secondary" href="styles.html">${strings.styles_link}`);
    expect(pageOf(lang, "styles.html")).toContain(`<a class="btn btn-secondary" href="widget.html">${strings.widget_link}`);
  });
});

describe("website: sitemap dates", () => {
  const sitemap = readFileSync(join(SITE, "sitemap.xml"), "utf8");
  const dates = JSON.parse(readFileSync(join(SITE, "lastmod.json"), "utf8"));
  const lastmodOf = (path) => sitemap.match(new RegExp(`<loc>https://calmcalendar\\.co\\.uk/${path.replace(/index\.html$/, "")}</loc>\\s*<lastmod>([\\d-]+)</lastmod>`))[1];

  it.each(PAGES)("%s: is dated the day its page last changed, kept with the hash of the page in site/lastmod.json", (path) => {
    const html = readFileSync(join(SITE, path), "utf8").replaceAll("\r\n", "\n");
    expect(dates[path]).toEqual([createHash("sha256").update(html).digest("hex").slice(0, 16), lastmodOf(path)]);
  });

  it("site/lastmod.json keeps only those pages", () => {
    expect(Object.keys(dates).sort()).toEqual([...PAGES].sort());
  });
});

describe("website: privacy policy", () => {
  it("its description names what a reader of the policy looks for: the Google data, the anonymous statistics, taking access back and deleting", () => {
    const { privacy_description } = stringsOf("en");
    for (const words of ["Google Calendar data", "anonymous usage statistics", "remove access", "delete your data"]) expect(privacy_description).toContain(words);
  });

  it.each(LANGS)("%s: its description is the page's own and a search result shows it whole", (lang) => {
    const { privacy_description } = stringsOf(lang);
    expect([...privacy_description].length).toBeLessThanOrEqual(LONGEST_DESCRIPTION);
    expect(privacy_description).not.toContain("—");
    expect(pageOf(lang, "privacy.html")).toContain(`<meta name="description" content="${privacy_description}">`);
  });
});

describe("website: Telegram channel", () => {
  const LINK = `<li><a href="https://t.me/calmcalendar">Telegram</a></li>`;

  it.each(LANGS)("%s: the footer of the home page, the styles, the policy and the terms links to its open address, where the posts read without Telegram", (lang) => {
    for (const name of TRANSLATED) expect(pageOf(lang, name)).toContain(LINK);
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

  it("has a button to install the app from Microsoft Store", () => {
    const button = new JSDOM(page).window.document.querySelector(".doc-head a.btn-primary");
    expect(button.getAttribute("href")).toBe(`${STORE_URL}?cid=website`);
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.textContent.trim()).toBe("Get it from Microsoft Store");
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

  it.each(PAGES)("%s loads the Cloudflare Web Analytics beacon once, as the last thing in the body", (page) => {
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
    for (const page of PAGES) {
      const html = readFileSync(join(SITE, page), "utf8");
      const sources = [...html.matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/g)].map((m) => m[1]).filter((src) => /^(https?:)?\/\//.test(src));
      expect(sources, page).toEqual(["https://static.cloudflareinsights.com/beacon.min.js"]);
    }
  });
});

describe("website: privacy policy", () => {
  it.each(LANGS.filter((lang) => !["ja", "ko", "zh"].includes(lang)))("%s: separates the masked address example from the previous word", (lang) => {
    const policy = readFileSync(join(SITE, lang === "en" ? "" : lang, "privacy.html"), "utf8");
    expect(policy).toContain(" (<code>a***@gmail.com</code>)");
  });

  it.each(LANGS)("%s: the log paragraph names the last version that wrote masked addresses and shows one", (lang) => {
    const policy = readFileSync(join(SITE, lang === "en" ? "" : lang, "privacy.html"), "utf8");
    const paragraph = policy.match(/<li>(?:(?!<\/li>)[\s\S])*com\.arseni\.calmcalendar\\logs[\s\S]*?<\/li>/)[0];
    expect(paragraph).toContain("0.20.1");
    expect(paragraph).toContain("<code>a***@gmail.com</code>");
  });

  it.each([
    ["en", "usually", "may"], ["es", "normalmente", "puede"], ["pt", "normalmente", "pode"], ["fr", "généralement", "peut"], ["de", "in der Regel", "kann"],
    ["ru", "обычно", "может"], ["uk", "зазвичай", "може"], ["be", "звычайна", "можа"], ["zh", "通常", "可能"], ["ja", "通常", "ことがあります"],
    ["ko", "보통", "수"], ["hi", "आम तौर पर", "सकता"], ["bn", "সাধারণত", "পারে"], ["ar", "عادةً", "قد يبقى"],
  ])("%s: an uninstall usually deletes the data and the install number, but they may stay; the number is asked for before the folders go", (lang, usually, may) => {
    const document = new JSDOM(pageOf(lang, "privacy.html")).window.document;
    const points = (id) => [...document.querySelectorAll(`#${id} ~ ul > li`)];
    const number = points("usage-statistics").find((li) => li.querySelector('a[href="#deleting"]'));
    const deleting = points("deleting").map((li) => li.textContent);
    const uninstall = deleting.findIndex((text) => text.includes("%APPDATA%\\com.arseni.calmcalendar") && text.includes("%LOCALAPPDATA%\\com.arseni.calmcalendar"));
    for (const text of [number?.textContent, deleting[uninstall]]) {
      expect(text).toContain(usually);
      expect(text).toContain(may);
    }
    expect(deleting[uninstall]).toContain("GitHub");
    expect(deleting.findIndex((text) => text.includes("telemetry.json"))).toBeLessThan(uninstall);
  });

  it.each(LANGS)("%s: the privacy policy takes effect on the date of the English one", (lang) => {
    const effective = (code) => readFileSync(join(SITE, code === "en" ? "" : code, "privacy.html"), "utf8").match(/<p class="doc-meta">[^<]*<time datetime="([\d-]+)"/)[1];
    expect(effective(lang)).toBe(effective("en"));
  });

  it.each(["privacy", "terms"])("every translation of %s says at its top that the English text applies", (doc) => {
    const noted = LANGS.filter((lang) => {
      const page = readFileSync(join(SITE, lang === "en" ? "" : lang, `${doc}.html`), "utf8");
      return new RegExp(`<p class="doc-note">[^<]*<a href="[^"]*${doc}(?:\\.html)?" hreflang="en">`).test(page);
    });
    expect(noted).toEqual(LANGS.filter((lang) => lang !== "en"));
  });

  it("a changed privacy policy takes a new effective date", () => {
    const POLICY = { date: "2027-01-02", sha256: "d2fcdd8d8e5b4982a98fc75ca3870100d949fe2231b023f72d7a9b9645af7ad4" };
    const texts = LANGS.map((lang) => readFileSync(join(SITE, "i18n", "docs", `privacy.${lang}.html`), "utf8").replaceAll("\r\n", "\n").replace(/<p class="doc-meta">.*<\/p>/, ""));
    const sha256 = createHash("sha256").update(texts.join("\n")).digest("hex");
    const date = readFileSync(join(SITE, "i18n", "docs", "privacy.en.html"), "utf8").match(/<time datetime="([\d-]+)"/)[1];
    expect({ date, sha256 }, "the text changed: give the policy a new effective date in every language, then put both here").toEqual(POLICY);
  });

  it("the privacy policy tells how often the app looks for updates", () => {
    const schedule = readFileSync(join(ROOT, "src-tauri", "src", "update_schedule.rs"), "utf8");
    const every = (source) => schedule.match(new RegExp(`fn every\\(self\\)[\\s\\S]*?Source::${source} => ([^,]+),`))[1];
    const policy = readFileSync(join(SITE, "privacy.html"), "utf8");
    // another time in the code is another text here, in every language
    expect([every("GitHub"), every("Store")]).toEqual(["DAY", "4 * HOUR"]);
    expect(policy).toMatch(/it asks GitHub .* once a day for the number of the latest version/);
    expect(policy).toContain("asks only Microsoft Store, every four hours, whether an update is out");
    // `found_before` and `retry_after` of the schedule, `after_install` of updater.rs
    expect(policy).toContain("sooner at every start of the app while an update it found is not installed, and after a check that could not reach GitHub or the Store; the version from GitHub also right after an update that did not install");
  });

  it.each(LANGS)("%s: the privacy policy links GitHub's privacy statement, as GitHub serves the installers and their updates", (lang) => {
    const policy = readFileSync(join(SITE, lang === "en" ? "" : lang, "privacy.html"), "utf8");
    expect(policy).toContain('<a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">');
  });

  it.each([
    ["en", "subtask"],
    ["ru", "подзадач"],
    ["uk", "підзавдан"],
    ["be", "падзадач"],
    ["de", "unteraufgabe"],
    ["es", "subtarea"],
    ["fr", "sous-tâche"],
    ["pt", "subtarefa"],
    ["ar", "مهمة فرعية"],
    ["hi", "सबटास्क"],
    ["bn", "সাবটাস্ক"],
    ["ja", "サブタスク"],
    ["ko", "하위 할 일"],
    ["zh", "子任务"],
  ])("%s: the privacy policy tells, in the app's words, whether a new task is a subtask, roughly how many are open and what the side panel shows", (lang, subtask) => {
    const policy = textOf(pageOf(lang, "privacy.html")).toLowerCase();
    const tasks = policy.slice(policy.indexOf(subtask), policy.indexOf(subtask) + 600);
    expect(tasks).toMatch(/9\D[^]*10/);
    expect(tasks).toContain(dictOf(lang).toolbar.sidebar.toLowerCase());
  });
});

describe("website: the approved texts", () => {
  it.each(LANGS)("%s: every text of the dictionary is on a page", (lang) => {
    const html = TRANSLATED.map((name) => pageOf(lang, name)).join("") + home("en");
    const missing = Object.entries(stringsOf(lang))
      .filter(([key]) => !(lang === "en" && key.startsWith("lang_suggest")))
      .filter(([, text]) => !html.includes(text.replace("{style}", stringsOf(lang).style_paper_name)))
      .map(([key]) => key);
    expect(missing).toEqual([]);
  });
});

describe("website: Styles page", () => {
  it.each(LANGS)("%s: has its own address, all its languages and a link from the home page", (lang) => {
    const page = pageOf(lang, "styles.html");
    const address = `https://calmcalendar.co.uk/${lang === "en" ? "" : `${lang}/`}styles.html`;
    expect(page).toContain(`<link rel="canonical" href="${address}">`);
    expect(page.match(/<link rel="alternate" hreflang="[^"]+" href="[^"]+\/styles\.html">/g)).toHaveLength(LANGS.length + 1);
    expect(home(lang)).toContain('href="styles.html"');
    expect(readFileSync(join(SITE, "sitemap.xml"), "utf8")).toContain(`<loc>${address}</loc>`);
  });

  it("the previews of the home page lead to the sections of the styles", () => {
    const targets = [...home("en").matchAll(/href="styles\.html#([\w-]+)"/g)].map((m) => m[1]);
    expect(targets).toEqual(["classic", "paper", "obsidian", "showcase", "monochrome"]);
    for (const id of targets) expect(pageOf("en", "styles.html")).toContain(`id="${id}"`);
  });

  const STYLE_IDS = { classic: "classic", paper: "paper", obsidian: "obsidian", showcase: "showcase", monochrome: "mono" };
  const heading = (lang, id) => pageOf(lang, "styles.html").match(new RegExp(`<h2 id="${id}-title"[^>]*>([^<]*)</h2>`))[1];

  it.each(LANGS)("%s: calls every style as the app does, on every place that names one", (lang) => {
    const { styles } = dictOf(lang).settings;
    const previews = home(lang);
    const page = pageOf(lang, "styles.html");
    const strings = stringsOf(lang);
    expect(heading(lang, "calm")).toBe(styles.calm);
    for (const [id, key] of Object.entries(STYLE_IDS)) {
      const name = styles[key];
      expect(heading(lang, id), id).toBe(name);
      expect(page, id).toContain(`href="#${id}">${name}</a>`);
      expect(page, id).toContain(`alt="${strings.style_shot_alt.replace("{style}", name)}"`);
      expect(previews, id).toMatch(new RegExp(`href="styles\\.html#${id}">[\\s\\S]*?<span>${name}</span></a>`));
      for (const text of ["feature_p_7", "styles_lead", "styles_page_title"]) expect(strings[text], text).toContain(name);
    }
  });

  it.each(LANGS)("%s: the heading font of each style has every Latin and Cyrillic letter of its name", (lang) => {
    for (const [id, font] of [["paper", "cormorant-garamond"], ["obsidian", "manrope"], ["showcase", "unbounded"], ["monochrome", "geist-mono"]]) {
      const letters = packageLetters(font);
      expect([...heading(lang, id)].filter((letter) => /[\p{Script=Latin}\p{Script=Cyrillic}]/u.test(letter) && !letters.has(letter)), id).toEqual([]);
    }
  });

  it.each([["en", "Jost"], ["ru", "Jost"], ["uk", "Manrope"], ["be", "Manrope"]])("%s: names the font Calm has in this language, %s", (lang, font) => {
    const label = pageOf(lang, "styles.html").match(/id="calm"[\s\S]*?<p class="eyebrow">([^<]*)</)[1];
    expect(label).toBe(`${stringsOf(lang).style_new} · ${font}`);
  });
});

describe("website: widget page", () => {
  it("the answer about doing without an app says only what the Google help it links to says: no desktop app, the browser instead", () => {
    const { wp_a_5 } = stringsOf("en");
    expect(pageOf("en", "widget.html")).toContain(`${wp_a_5} <a href="https://support.google.com/calendar/answer/2465776">`);
    expect(wp_a_5).toContain("no desktop app");
    expect(wp_a_5).toContain("browser");
    expect(wp_a_5).not.toMatch(/install/i);
  });

  it("uk: the install step says \"install\" in Ukrainian, as the guides do", () => {
    expect(stringsOf("uk").wp_step_h_1).toBe(stringsOf("uk").gd_step_h_1);
  });

  const COMMAND = `winget install ${STORE_URL.split("/").pop()}`;

  it.each(LANGS)("%s: has its own address, all its languages and a link from the widget section of the home page", (lang) => {
    const page = pageOf(lang, "widget.html");
    const address = `https://calmcalendar.co.uk/${lang === "en" ? "" : `${lang}/`}widget.html`;
    expect(page).toContain(`<link rel="canonical" href="${address}">`);
    expect(page.match(/<link rel="alternate" hreflang="[^"]+" href="[^"]+\/widget\.html">/g)).toHaveLength(LANGS.length + 1);
    expect(home(lang).match(/<section[^>]* id="widget"[\s\S]*?<\/section>/)[0]).toContain('href="widget.html"');
    expect(readFileSync(join(SITE, "sitemap.xml"), "utf8")).toContain(`<loc>${address}</loc>`);
  });

  it.each(LANGS)("%s: is a widget for Google Calendar, in texts a search result shows whole and without an em dash", (lang) => {
    const strings = stringsOf(lang);
    for (const key of ["wp_title", "wp_heading", "wp_description"]) expect(strings[key], key).toContain(FOR_GOOGLE_CALENDAR[lang]);
    expect([...strings.wp_title].length).toBeLessThanOrEqual(LONGEST_TITLE);
    expect([...strings.wp_description].length).toBeLessThanOrEqual(LONGEST_DESCRIPTION);
    const texts = Object.entries(strings).filter(([key]) => key.startsWith("wp_"));
    expect(texts.filter(([, text]) => text.includes("—")).map(([key]) => key)).toEqual([]);
  });

  it.each(LANGS)("%s: the typed event is the example of the home page, the Join button is named as in the app", (lang) => {
    const strings = stringsOf(lang);
    const typed = (text) => text.match(/[“«„「](.+?)[”»“」]/)[1].trim();
    expect(typed(strings.wp_shows_p_5)).toBe(typed(strings.feature_p_3));
    expect(strings.wp_shows_p_4).toMatch(new RegExp(`[“«„「‘]\\s*${dictOf(lang).meeting.join}\\s*[”»“」’]`));
  });

  const COUNTS = {
    en: { 3: "three", 5: "five" },
    es: { 3: "tres", 5: "cinco" },
    pt: { 3: "três", 5: "cinco" },
    fr: { 3: "trois", 5: "cinq" },
    de: { 3: "drei", 5: "fünf" },
    ru: { 3: "трёх", 5: "пять" },
    uk: { 3: "трьох", 5: "п’ять" },
    be: { 3: "тры", 5: "пяць" },
    zh: { 3: "三", 5: "五" },
    ja: { 3: "3 件", 5: "5 件" },
    ko: { 3: "3개", 5: "5개" },
    hi: { 3: "तीन", 5: "पाँच" },
    bn: { 3: "তিনটি", 5: "পাঁচটি" },
    ar: { 3: "ثلاث", 5: "الخمسة" },
  };
  const firstNumber = (text) => Number(text.match(/\d+/)[0]);
  const HOUR = 3_600_000;
  const MINUTE = 60_000;

  it.each(LANGS)("%s: says how many events and tasks the widget shows, as many as it does", (lang) => {
    const strings = stringsOf(lang);
    expect(strings.wp_shows_h_2).toContain(COUNTS[lang][MAX_EVENTS]);
    expect(strings.wp_shows_p_3).toContain(COUNTS[lang][MAX_TASKS]);
  });

  it.each(LANGS)("%s: the countdown and the Join button appear as early as the page says", (lang) => {
    const strings = stringsOf(lang);
    const now = new Date(2026, 11, 16, 9, 0);
    const event = (start) => ({ title: "Meeting", start: new Date(start), end: new Date(start + HOUR), allDay: false });
    const ahead = firstNumber(strings.wp_shows_p_1) * HOUR;
    expect(countdown([event(now.getTime() + ahead)], now)).not.toBeNull();
    expect(countdown([event(now.getTime() + ahead + MINUTE)], now)).toBeNull();
    const start = new Date(2026, 11, 16, 10, 0);
    const early = firstNumber(strings.wp_shows_p_4.replace(/Google Meet|Zoom|Teams/g, "")) * MINUTE;
    expect(isJoinable(start, event(start.getTime()).end, new Date(start.getTime() - early))).toBe(true);
    expect(isJoinable(start, event(start.getTime()).end, new Date(start.getTime() - early - 1))).toBe(false);
  });

  it.each(LANGS)("%s: the typed example makes a 50-minute event tomorrow at the hour it names, with a title", (lang) => {
    const strings = stringsOf(lang);
    const typed = strings.wp_shows_p_5.match(/[“«„「](.+?)[”»“」]/)[1].trim();
    const now = new Date(2026, 11, 16, 9, 0);
    const event = parseQuick(typed, now, [], lang);
    expect(event.allDay, typed).toBe(false);
    expect([event.start.getDate(), event.start.getHours(), event.start.getMinutes()], typed).toEqual([17, lang === "zh" ? 15 : 19, 0]);
    expect(event.end.getTime() - event.start.getTime(), typed).toBe(50 * MINUTE);
    expect(event.title, typed).not.toMatch(/\d/);
  });

  it.each(LANGS)("%s: leads to the Store and gives the command of the same app", (lang) => {
    const page = pageOf(lang, "widget.html");
    expect(page.split(`href="${STORE_URL}?cid=website"`)).toHaveLength(3);
    expect(page).toContain(`<code dir="ltr" translate="no">${COMMAND}</code>`);
  });
});

describe("website: page about the desktop app for Google Calendar", () => {
  const guide = (lang) => pageOf(lang, GUIDE);
  const typed = (text) => text.match(/[“«„「](.+?)[”»“」]/)[1].trim();

  it.each(LANGS)("%s: has its own address, all its languages, a place in the sitemap and a link from the download section of the home page", (lang) => {
    const address = `https://calmcalendar.co.uk/${lang === "en" ? "" : `${lang}/`}${GUIDE}`;
    expect(guide(lang)).toContain(`<link rel="canonical" href="${address}">`);
    expect(guide(lang).match(new RegExp(`<link rel="alternate" hreflang="[^"]+" href="[^"]+/${GUIDE}">`, "g"))).toHaveLength(LANGS.length + 1);
    expect(readFileSync(join(SITE, "sitemap.xml"), "utf8")).toContain(`<loc>${address}</loc>`);
    expect(home(lang).match(/<section[^>]* id="get"[\s\S]*?<\/section>/)[0]).toContain(`href="${GUIDE}"`);
  });

  it.each(LANGS)("%s: calls it an app for Google Calendar, in a title and a description of its own that a search result shows whole, without an em dash", (lang) => {
    const strings = stringsOf(lang);
    for (const key of ["gd_title", "gd_heading", "gd_description"]) expect(strings[key], key).toContain(FOR_GOOGLE_CALENDAR[lang]);
    expect([...strings.gd_title].length).toBeLessThanOrEqual(LONGEST_TITLE);
    expect([...strings.gd_description].length).toBeLessThanOrEqual(LONGEST_DESCRIPTION);
    expect([strings.title, strings.wp_title, strings.styles_page_title]).not.toContain(strings.gd_title);
    expect([strings.meta_description, strings.wp_description, strings.styles_page_description]).not.toContain(strings.gd_description);
    expect(guide(lang)).toContain(`<title>${strings.gd_title}</title>`);
    expect(guide(lang)).toContain(`<meta name="description" content="${strings.gd_description}">`);
    const texts = Object.entries(strings).filter(([key]) => key.startsWith("gd_"));
    expect(texts.filter(([, text]) => text.includes("—")).map(([key]) => key)).toEqual([]);
  });

  it.each(LANGS)("%s: has one main heading", (lang) => {
    expect(guide(lang).match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it.each(LANGS)("%s: leads to the Store, to the installers on GitHub and gives the command of the same Store app", (lang) => {
    const page = guide(lang);
    expect(page.split(`href="${STORE_URL}?cid=website"`)).toHaveLength(3);
    expect(page).toContain('href="https://github.com/Guck111/calm-calendar/releases"');
    expect(page).toContain(`<code dir="ltr" translate="no">winget install ${STORE_URL.split("/").pop()}</code>`);
  });

  it.each(LANGS)("%s: quotes the two calendar boxes of Google and the button that tries again as the app does", (lang) => {
    const strings = stringsOf(lang);
    const { calendarAccess } = dictOf(lang);
    expect(strings.gd_box_1).toBe(calendarAccess.calendarList);
    expect(strings.gd_box_2).toBe(calendarAccess.events);
    expect(strings.gd_consent_missing).toContain(calendarAccess.retry);
  });

  it.each(LANGS)("%s: names the Store button, the first-start card, the account button, the settings section, the shortcut and the typed example as the app does", (lang) => {
    const strings = stringsOf(lang);
    const dict = dictOf(lang);
    expect(strings.gd_step_p_1).toContain(strings.cta_store);
    expect(strings.gd_step_p_3).toContain(dict.welcome.title);
    expect(strings.gd_a_5).toContain(dict.accounts.add);
    expect(strings.gd_a_6).toContain(`${dict.common.settings} ${lang === "ar" ? "←" : "→"} ${dict.settings.groupHelp}`);
    const shortcut = (text) => text.match(/(?:Ctrl|Strg)\+Alt\+\p{L}+/u)[0];
    expect(shortcut(strings.gd_get_p_3)).toBe(shortcut(strings.feature_p_3));
    if (lang === "en") expect(shortcut(strings.gd_get_p_3)).toBe(hotkeyLabel(DEFAULT_QUICK_HOTKEY));
    expect(typed(strings.gd_get_p_3)).toBe(typed(strings.feature_p_3));
    expect(strings.gd_tray_text).toContain(dict.meeting.join);
  });

  it.each(LANGS)("%s: the structured data gives the steps and the questions of the page", (lang) => {
    const strings = stringsOf(lang);
    const data = structuredData(guide(lang));
    const howTo = data.find((item) => item["@type"] === "HowTo");
    expect(howTo.name).toBe(strings.gd_steps_title);
    expect(howTo.step.map((step) => step.name)).toEqual([1, 2, 3].map((n) => strings[`gd_step_h_${n}`]));
    const shown = [...guide(lang).matchAll(/<summary>([^<]*)<\/summary><div><p>(.*?)(?: <a [^>]*>[^<]*<\/a>)?<\/p><\/div>/g)].map(([, q, a]) => [q, a]);
    expect(shown.length).toBeGreaterThan(4);
    const told = data.find((item) => item["@type"] === "FAQPage").mainEntity.map((q) => [q.name, q.acceptedAnswer.text]);
    expect(told).toEqual(shown.map(([q, a]) => [q, JSDOM.fragment(a).textContent]));
  });

  it.each(LANGS)("%s: names the views of the calendar as the app does", (lang) => {
    const text = stringsOf(lang).gd_get_p_1.toLocaleLowerCase(lang);
    for (const view of Object.values(dictOf(lang).toolbar.views)) expect(text, view).toContain(view.toLocaleLowerCase(lang));
  });

  it.each(LANGS)("%s: the GitHub step links the installers and, while they are not signed for Windows, says what Windows shows", (lang) => {
    const tauri = readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8");
    expect(tauri).not.toMatch(/certificateThumbprint|signCommand/);
    const release = readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8");
    expect(release).not.toMatch(/signtool|AzureSignTool|trusted-signing|artifact-signing|Set-AuthenticodeSignature/i);
    const step = guide(lang).match(/<ol class="steps">\s*<li>([\s\S]*?)<\/li>/)[1];
    expect(step).toContain('href="https://github.com/Guck111/calm-calendar/releases"');
    expect(step).toContain(stringsOf(lang).gd_step_unsigned);
  });

  it.each(LANGS)("%s: the tray section says where a hidden icon is, the widget link stands by the widget", (lang) => {
    const strings = stringsOf(lang);
    const section = (text) => guide(lang).match(new RegExp(`<section[^>]*>(?:(?!</section>)[\\s\\S])*>${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}<[\\s\\S]*?</section>`))[0];
    expect(section(strings.gd_tray_title)).toContain(strings.gd_tray_hidden);
    expect(section(strings.gd_tray_title)).not.toContain('href="widget.html"');
    expect(section(strings.gd_get_h_2)).toContain('href="widget.html"');
  });

  it.each([
    ["uk", /^gd_/, /установ/i, "the app says «встанов-»"],
    ["de", /^gd_/, /Google Kalender App/, "a compound takes hyphens"],
    ["ja", /^gd_/, /この版/, "the app says バージョン"],
    ["bn", /^gd_/, /এর এর/, "a doubled word"],
    ["fr", /^gd_tray_text$/, /ailleurs et il /, "«il» has nothing to stand for"],
    ...["ru", "uk", "be"].map((lang) => [lang, /_lead$/, /Calm Calendar: /, "a colon in place of a dash reads as a heading"]),
    ...LANGS.map((lang) => [lang, /^(gd|gt|ma|cr|of|ol|qa)_/, /«[^»]*«/, "an app's words in quotes that hold quotes read as «…«…»»"]),
  ])("%s: the guides have no %s text matching %s: %s", (lang, keys, wrong) => {
    const texts = Object.entries(stringsOf(lang)).filter(([key]) => keys.test(key));
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter(([, text]) => wrong.test(text)).map(([key]) => key)).toEqual([]);
  });

  it("shows the tray agenda in three palettes, dark and light, at the size of its files", () => {
    const images = [...guide("en").matchAll(/<img class="([^"]+)" src="shots\/(\w+\/agenda-\w+)\.webp" width="(\d+)" height="(\d+)"/g)];
    expect(images.map((m) => `${m[1]}: ${m[2]}`).sort()).toEqual(
      ["yellow", "scarlet", "violet"].flatMap((p) => ["dark", "light"].map((t) => `on-${t} in-${p}: ${p}/agenda-${t}`)).sort(),
    );
    for (const [, , file, width, height] of images) expect(webpSize(`shots/${file}.webp`), file).toEqual([Number(width), Number(height)]);
  });
});

describe("website: guides", () => {
  const ALL = [{ file: GUIDE, key: "gd" }, ...GUIDES];
  const CASES = GUIDES.flatMap((guide) => LANGS.map((lang) => [guide.file, lang, guide]));
  const sitemap = readFileSync(join(SITE, "sitemap.xml"), "utf8");
  const wordOf = (lang, path) => {
    const word = path.split(".").reduce((part, name) => part[name], dictOf(lang));
    return typeof word === "function" ? word("").replace(/\s*[:：]\s*$/, "") : word;
  };

  it.each(CASES)("%s, %s: has its own address, all its languages and a place in the sitemap", (file, lang) => {
    const address = `https://calmcalendar.co.uk/${lang === "en" ? "" : `${lang}/`}${file}`;
    const page = pageOf(lang, file);
    expect(page).toContain(`<link rel="canonical" href="${address}">`);
    expect(page.match(new RegExp(`<link rel="alternate" hreflang="[^"]+" href="[^"]+/${file}">`, "g"))).toHaveLength(LANGS.length + 1);
    expect(sitemap).toContain(`<loc>${address}</loc>`);
  });

  it.each(CASES)("%s, %s: other guides link to it, and it links back to others", (file, lang) => {
    expect(ALL.filter((other) => other.file !== file && pageOf(lang, other.file).includes(`href="${file}"`)).length).toBeGreaterThan(0);
    expect(ALL.filter((other) => other.file !== file && pageOf(lang, file).includes(`href="${other.file}"`)).length).toBeGreaterThan(0);
  });

  it.each(CASES)("%s, %s: one main heading, a title and a description of its own that a search result shows whole, for Google Calendar, without an em dash", (file, lang, { key }) => {
    const strings = stringsOf(lang);
    const page = pageOf(lang, file);
    expect(page.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(page).toContain(`<title>${strings[`${key}_title`]}</title>`);
    expect(page).toContain(`<meta name="description" content="${strings[`${key}_description`]}">`);
    expect([...strings[`${key}_title`]].length).toBeLessThanOrEqual(LONGEST_TITLE);
    expect([...strings[`${key}_description`]].length).toBeLessThanOrEqual(LONGEST_DESCRIPTION);
    expect(strings[`${key}_description`]).toContain(FOR_GOOGLE_CALENDAR[lang]);
    const titles = [strings.title, strings.wp_title, strings.styles_page_title, ...ALL.map((other) => strings[`${other.key}_title`])];
    expect(titles.filter((title) => title === strings[`${key}_title`])).toHaveLength(1);
    const texts = Object.entries(strings).filter(([name]) => name.startsWith(`${key}_`));
    expect(texts.length).toBeGreaterThan(30);
    expect(texts.filter(([, text]) => text.includes("—")).map(([name]) => name)).toEqual([]);
  });

  it.each(CASES)("%s, %s: leads to the Store, to the installers on GitHub and gives the winget command of the same Store app", (file, lang) => {
    const page = pageOf(lang, file);
    expect(page.split(`href="${STORE_URL}?cid=website"`)).toHaveLength(3);
    expect(page).toContain('href="https://github.com/Guck111/calm-calendar/releases"');
    expect(page).toContain(`<p class="cta-terminal">${stringsOf(lang).cta_terminal} <code dir="ltr" translate="no">winget install ${STORE_URL.split("/").pop()}</code></p>`);
  });

  it.each(CASES)("%s, %s: the structured data gives the steps and the questions with the answers of the page", (file, lang, { key }) => {
    const strings = stringsOf(lang);
    const data = structuredData(pageOf(lang, file));
    expect(data.find((item) => item["@type"] === "HowTo").step.map((step) => step.name)).toEqual([1, 2, 3].map((n) => strings[`${key}_step_h_${n}`]));
    const shown = [...pageOf(lang, file).matchAll(/<summary>([^<]*)<\/summary><div><p>(.*?)(?: <a [^>]*>[^<]*<\/a>)?<\/p><\/div>/g)].map(([, q, a]) => [q, a]);
    expect(shown).toHaveLength(4);
    expect(data.find((item) => item["@type"] === "FAQPage").mainEntity.map((q) => [q.name, q.acceptedAnswer.text])).toEqual(shown);
  });

  it.each(CASES)("%s, %s: quotes the app in its own words", (file, lang, { words }) => {
    const strings = stringsOf(lang);
    for (const [key, paths] of Object.entries(words)) for (const path of paths) expect(strings[key], `${key}: ${path}`).toContain(wordOf(lang, path));
  });

  it.each(GUIDES.map((guide) => [guide.file, guide]))("%s: shows its screenshots in three palettes, dark and light, at the size of their files", (file, { shots }) => {
    const page = pageOf("en", file);
    for (const shot of shots) {
      const images = [...page.matchAll(new RegExp(`<img class="([^"]+)" src="shots/(\\w+/${shot}-\\w+)\\.webp" width="(\\d+)" height="(\\d+)"`, "g"))];
      expect(images.map((m) => `${m[1]}: ${m[2]}`).sort(), shot).toEqual(["yellow", "scarlet", "violet"].flatMap((p) => ["dark", "light"].map((t) => `on-${t} in-${p}: ${p}/${shot}-${t}`)).sort());
      for (const [, , picture, width, height] of images) expect(webpSize(`shots/${picture}.webp`), picture).toEqual([Number(width), Number(height)]);
    }
  });
});

describe("website: guide to Google Tasks", () => {
  const THREE = { en: "three", es: "tres", pt: "três", fr: "trois", de: "drei", ru: "трёх", uk: "трьох", be: "трох", zh: "三", ja: "3 件", ko: "3개", hi: "तीन", bn: "তিনটি", ar: "ثلاث" };

  it.each(LANGS)("%s: says how many tasks the widget shows, as many as it does", (lang) => {
    expect(MAX_TASKS).toBe(3);
    expect(stringsOf(lang).gt_side_text).toContain(THREE[lang]);
  });
});

describe("site tests: numbers in any script", () => {
  it("reads Arabic, Persian, Devanagari and Bengali digits as Latin ones", () => {
    expect(latinDigits("٨٠ ۸۰ ८० ৮০ 80")).toBe("80 80 80 80 80");
  });
});

describe("website: guide to the calendar offline", () => {

  it.each(LANGS)("%s: keeps as many answers of Google as the app does", (lang) => {
    const strings = stringsOf(lang);
    const kept = String(constant("src/shared/api/cache.ts", "MAX_ENTRIES"));
    expect(latinDigits(strings.of_step_p_2)).toContain(kept);
    expect(latinDigits(strings.of_a_4)).toContain(kept);
  });

  it.each(LANGS)("%s: the answer about Google Calendar offline links Google's help", (lang) => {
    expect(pageOf(lang, "offline-calendar.html")).toMatch(/<summary>[^<]*<\/summary><div><p>[^<]* <a href="https:\/\/support\.google\.com\/calendar\/answer\/2465776">/);
  });
});

describe("website: guide to an Outlook calendar", () => {
  const PLANS = { en: "plan", es: "previst", pt: "plano", fr: "prévu", de: "geplant", ru: "план", uk: "план", be: "заплан", zh: "计划", ja: "予定", ko: "계획", hi: "योजना", bn: "পরিকল্পনা", ar: "الخطط" };

  it.each(LANGS)("%s: promises no Outlook accounts, which are not planned for now", (lang) => {
    expect(stringsOf(lang).ol_a_2).not.toContain(PLANS[lang]);
  });

  it.each(LANGS)("%s: says first that the calendar does not get into Google Calendar, and links Microsoft's help to publish it", (lang) => {
    const page = pageOf(lang, "outlook-calendar.html");
    expect(page).toContain('<a href="https://support.microsoft.com/en-us/office/share-your-calendar-in-outlook-on-the-web-7ecef8ae-139c-40d9-bae2-a23977ee58d5">');
    expect(page.indexOf(stringsOf(lang).ol_lead)).toBeLessThan(page.indexOf('<ol class="steps">'));
  });

  it.each(LANGS)("%s: keeps a downloaded copy as long as the app does", (lang) => {
    const minutes = Number(readFileSync(join(ROOT, "src", "shared", "api", "feeds.ts"), "utf8").match(/FRESH_MS = (\d+) \* 60_000/)[1]);
    expect(latinDigits(stringsOf(lang).ol_point_p_3)).toContain(String(minutes));
  });
});

describe("website: guide to quick add", () => {
  const typed = (text) => text.match(/[“«„「](.+?)[”»“」]/)[1].trim();
  const shortcut = (text) => text.match(/(?:Ctrl|Strg)\+Alt\+\p{L}+/u)[0];

  it.each(LANGS)("%s: the typed example is that of the home page and makes an event with a time and a title", (lang) => {
    const strings = stringsOf(lang);
    expect(typed(strings.qa_step_p_3)).toBe(typed(strings.feature_p_3));
    const event = parseQuick(typed(strings.qa_step_p_3), new Date(2026, 11, 16, 9, 0), [], lang);
    expect(event.allDay).toBe(false);
    expect(event.title).not.toBe("");
  });

  it.each(LANGS)("%s: names the shortcut as the home page does, the app's default in English", (lang) => {
    const strings = stringsOf(lang);
    for (const key of ["qa_description", "qa_step_h_2", "qa_q_1"]) expect(shortcut(strings[key]), key).toBe(shortcut(strings.feature_p_3));
    if (lang === "en") expect(shortcut(strings.qa_step_h_2)).toBe(hotkeyLabel(DEFAULT_QUICK_HOTKEY));
  });

  it.each(LANGS)("%s: the other shortcuts are those Settings offers, written like the default", (lang) => {
    const strings = stringsOf(lang);
    const [ctrl, space] = [shortcut(strings.feature_p_3).split("+")[0], shortcut(strings.feature_p_3).split("+").at(-1)];
    const named = [...strings.qa_step_p_2.matchAll(/(?:Ctrl|Strg|Alt)\+[^\s,.、，]+/g)].map((m) => m[0]);
    expect(named).toHaveLength(2);
    expect(QUICK_HOTKEYS.slice(1).map((hotkey) => hotkeyLabel(hotkey).replace("Ctrl", ctrl).replace("Space", space).replace("Shift", lang === "de" ? "Umschalt" : "Shift"))).toEqual(named);
  });
});

describe("website: files of its own", () => {
  const workflow = readFileSync(join(ROOT, ".github", "workflows", "pages.yml"), "utf8").replace(/\r\n/g, "\n");
  const copied = workflow.match(/cp (?:-r )?(site\/.*) _site\/$/gm).flatMap((line) => line.match(/site\/[\w.*/-]+/g));
  const covered = (file) =>
    copied.some((path) => (path.includes("*") ? new RegExp(`^${path.replace(/[\\^$.+?()[\]{}|]/g, "\\$&").replaceAll("*", "[^/]*")}$`).test(file) : file === path || file.startsWith(`${path}/`)));
  const fromPage = (page) =>
    [...readFileSync(join(SITE, page), "utf8").matchAll(/<(?:img|script|link)\b[^>]*?\s(?:src|href)="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((src) => !/^https?:/.test(src))
      .map((src) => join("site", dirname(page), src).replace(/\\/g, "/"));
  const shared = [...home("en").matchAll(/https:\/\/calmcalendar\.co\.uk\/([\w/.-]+\.(?:webp|jpg|png))/g)].map((m) => `site/${m[1]}`);

  it("every picture, font, script and style sheet is there and goes online", () => {
    const fonts = ["styles.css", "styles-page.css"].flatMap((css) => [...readFileSync(join(SITE, css), "utf8").matchAll(/url\(([^)]+)\)/g)].map((m) => `site/${m[1]}`));
    const files = new Set([...PAGES.flatMap(fromPage), ...fonts, ...shared, "site/fonts/LICENSE.txt"]);
    expect(files.size).toBeGreaterThan(50);
    expect([...files].filter((file) => !existsSync(join(ROOT, file)))).toEqual([]);
    expect([...files].filter((file) => !covered(file))).toEqual([]);
  });

  it("the PAD descriptor goes online at the address it gives for itself", () => {
    const address = readFileSync(join(SITE, "pad_file.xml"), "utf8").match(/<Application_XML_File_URL>https:\/\/calmcalendar\.co\.uk\/([^<]+)<\/Application_XML_File_URL>/)[1];
    expect(covered(`site/${address}`)).toBe(true);
  });

  it("no page and no style sheet loads fonts or styles from another site", () => {
    for (const page of PAGES) expect(readFileSync(join(SITE, page), "utf8"), page).not.toMatch(/<link rel="(stylesheet|preload|preconnect)"[^>]*href="(https?:)?\/\//);
    for (const css of ["styles.css", "styles-page.css"]) expect(readFileSync(join(SITE, css), "utf8")).not.toMatch(/@import|https?:|url\(["']?\/\//);
  });

  const FIRST_SHOWN = "shots/yellow/week-dark.webp";

  it("every screenshot has its size and loads only when it is shown, but the one a first visit to a home page shows", () => {
    for (const page of PAGES) {
      for (const [img] of readFileSync(join(SITE, page), "utf8").matchAll(/<img[^>]*>/g)) {
        if (!(page.endsWith("index.html") && img.includes(FIRST_SHOWN))) expect(img, page).toMatch(/ width="\d+" height="\d+" alt="[^"]*" loading="lazy">/);
      }
    }
  });

  it.each(LANGS)("%s: the home page asks for the screenshot of the default palette and theme first, without waiting for the layout", (lang) => {
    const images = [...home(lang).matchAll(/<img[^>]*>/g)].map(([img]) => img);
    const first = images.filter((img) => img.includes(FIRST_SHOWN));
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/ width="\d+" height="\d+" alt="[^"]*" fetchpriority="high">/);
  });

  it("every screenshot of Calm comes in three palettes, dark and light", () => {
    for (const name of ["week", "month", "event", "schedule", "quick-add", "widget"]) {
      const files = [...home("en").matchAll(new RegExp(`<img class="([^"]+)" src="shots/(\\w+/${name}-\\w+)\\.webp"`, "g"))].map((m) => `${m[1]}: ${m[2]}`);
      expect(files.sort()).toEqual(
        ["yellow", "scarlet", "violet"].flatMap((p) => ["dark", "light"].map((t) => `on-${t} in-${p}: ${p}/${name}-${t}`)).sort(),
      );
    }
  });
});

describe("website: letters of its font", () => {
  it.each([["ru", "jost"], ["uk", "manrope"], ["be", "manrope"]])("%s: %s has every Cyrillic letter of the pages", (lang, font) => {
    const letters = packageLetters(font);
    for (const name of TRANSLATED) {
      const text = LANGUAGE_NAMES.reduce((rest, word) => rest.replaceAll(word, ""), textOf(pageOf(lang, name)));
      expect([...new Set(text.match(/[\p{Script=Cyrillic}№]/gu))].filter((letter) => !letters.has(letter)), name).toEqual([]);
    }
  });

  it.each(["jost", "manrope", "cormorant-garamond", "unbounded", "geist-mono"])("%s on the site is the same file as in the app", (font) => {
    for (const subset of ["latin", "cyrillic"]) {
      const original = readFileSync(join(ROOT, "node_modules", "@fontsource-variable", font, "files", `${font}-${subset}-wght-normal.woff2`));
      expect(readFileSync(join(SITE, "fonts", `${font}-${subset}.woff2`)).equals(original), subset).toBe(true);
    }
  });

  it("Ukrainian and Belarusian words are set in Manrope on every page: in the lists of languages too", () => {
    for (const page of PAGES) {
      for (const word of ["Українська", "Беларуская"]) {
        const marked = readFileSync(join(SITE, page), "utf8").match(new RegExp(`<(?:a|li)[^>]*>${word}`, "g"));
        for (const tag of marked) expect(tag, page).toMatch(/ lang="(uk|be)"/);
      }
    }
  });
});
