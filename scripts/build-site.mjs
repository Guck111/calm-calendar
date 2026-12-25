// Builds the website in every language:
// - home page from site/templates/index.html + site/i18n/<lang>.json
// - Privacy Policy and Terms of Use from site/templates/doc.html + site/i18n/docs/<doc>.<lang>.html
// - the styles of the app from site/templates/styles.html + site/i18n/<lang>.json
// - the desktop widget from site/templates/widget.html + site/i18n/<lang>.json
// - how to install the app, site/templates/google-calendar-desktop.html + site/i18n/<lang>.json
// - the other guides (GUIDES below), site/templates/guide.html + site/i18n/<lang>.json, keys of each start with its own prefix
// - "What's new" (site/whats-new.html, English only) from CHANGELOG.md; the app links to its "#v<version>"
// English goes to site/*.html, other languages to site/<lang>/*.html; plus site/sitemap.xml with hreflang alternates.
// The parts every page shares are in site/templates/parts.
// Run after editing a template, i18n/*.json or i18n/docs/*: node scripts/build-site.mjs
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { releasesHtml, releasesOf } from "./lib/changelog.mjs";
import { datesOf } from "./lib/lastmod.mjs";
import { stripTags } from "./lib/strip-tags.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "site");
const BASE_URL = "https://calmcalendar.co.uk";
const STORE_ID = "9N5HZ8P1QRMW";
const STORE_URL = `https://apps.microsoft.com/detail/${STORE_ID}`;
// Visits are counted by Cloudflare Web Analytics: no cookies, nothing stored in the browser (described in the
// privacy policy, section "This website"). The token names the site in Cloudflare > Web Analytics > Manage site;
// it is not a secret, every page carries it. The tag is the one Cloudflare gives for manual installation
const ANALYTICS_TOKEN = "61fef65b4cf44034bb3ba2fd8c5cfca5";
const ANALYTICS = `  <script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${ANALYTICS_TOKEN}"}'></script>`;
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const TODAY = new Date().toISOString().slice(0, 10);

// name: own-script name for the switcher; hreflang: code for search engines; locale: og:locale
const LANGS = {
  en: { name: "English", hreflang: "en", locale: "en_GB" },
  es: { name: "Español", hreflang: "es", locale: "es_ES" },
  pt: { name: "Português", hreflang: "pt", locale: "pt_BR" },
  fr: { name: "Français", hreflang: "fr", locale: "fr_FR" },
  de: { name: "Deutsch", hreflang: "de", locale: "de_DE" },
  ru: { name: "Русский", hreflang: "ru", locale: "ru_RU" },
  uk: { name: "Українська", hreflang: "uk", locale: "uk_UA" },
  be: { name: "Беларуская", hreflang: "be", locale: "be_BY" },
  zh: { name: "中文（简体）", hreflang: "zh-Hans", locale: "zh_CN" },
  ja: { name: "日本語", hreflang: "ja", locale: "ja_JP" },
  ko: { name: "한국어", hreflang: "ko", locale: "ko_KR" },
  hi: { name: "हिन्दी", hreflang: "hi", locale: "hi_IN" },
  bn: { name: "বাংলা", hreflang: "bn", locale: "bn_BD" },
  ar: { name: "العربية", hreflang: "ar", locale: "ar_AR", rtl: true },
};
const CODES = Object.keys(LANGS);
const DOCS = ["privacy", "terms"];
const WHATS_NEW = "whats-new.html";

const STYLES_PAGE = "styles.html";
const WIDGET_PAGE = "widget.html";
const GUIDE_PAGE = "google-calendar-desktop.html";
const GOOGLE_HELP = "https://support.google.com/calendar/answer/2465776";
const OUTLOOK_PUBLISH = "https://support.microsoft.com/en-us/office/share-your-calendar-in-outlook-on-the-web-7ecef8ae-139c-40d9-bae2-a23977ee58d5";

// Guides to one task each, built from site/templates/guide.html. key: prefix of their texts in i18n/<lang>.json;
// shot: [screenshot, alt key] under the hero; side: a small window next to its text (keys <key>_side_*), wide: a
// whole window under its text; steps, points and questions are numbered keys; sources: links after a text;
// related: the guides it links to. The install guide has a template of its own and is listed here for its links
const GUIDES = [
  {
    file: GUIDE_PAGE,
    key: "gd",
    related: ["google-tasks.html", "multiple-accounts.html", "calendar-reminders.html", "quick-add.html", "offline-calendar.html", "outlook-calendar.html"],
  },
  {
    file: "google-tasks.html",
    key: "gt",
    shot: ["tasks", "gt_shot_alt"],
    side: { shot: "widget", alt: "widget_alt", link: ["widget.html", "widget_link"] },
    related: [GUIDE_PAGE, "multiple-accounts.html", "quick-add.html"],
  },
  {
    file: "multiple-accounts.html",
    key: "ma",
    shot: ["week", "ma_shot_alt"],
    wide: ["overlap", "ma_side_alt"],
    related: [GUIDE_PAGE, "outlook-calendar.html", "calendar-reminders.html"],
  },
  {
    file: "calendar-reminders.html",
    key: "cr",
    side: { shot: "alert", alt: "cr_side_alt", window: 460 },
    related: [GUIDE_PAGE, "multiple-accounts.html", "quick-add.html"],
  },
  {
    file: "offline-calendar.html",
    key: "of",
    shot: ["offline", "of_shot_alt"],
    sources: { a_1: [GOOGLE_HELP, "wp_a_5_source"] },
    related: [GUIDE_PAGE, "outlook-calendar.html", "calendar-reminders.html"],
  },
  {
    file: "outlook-calendar.html",
    key: "ol",
    shot: ["feeds", "ol_shot_alt"],
    sources: { step_1: [OUTLOOK_PUBLISH, "ol_step_1_source"] },
    related: [GUIDE_PAGE, "multiple-accounts.html", "offline-calendar.html"],
  },
  {
    file: "quick-add.html",
    key: "qa",
    shot: ["quick-add", "calm_quick_alt"],
    side: { shot: "quick", alt: "qa_side_alt", window: 520 },
    related: [GUIDE_PAGE, "google-tasks.html", "calendar-reminders.html"],
  },
];
const guideOf = (file) => GUIDES.find((g) => g.file === file);

// Jost has no "і", "ї", "є" and "ґ": these languages are set in Manrope, as in the app
const WITHOUT_JOST = ["uk", "be"];
const calmFont = (lang) => (WITHOUT_JOST.includes(lang) ? "Manrope" : "Jost");

// names of fonts are not translated
const STYLES = [
  { id: "calm", shot: "week" },
  { id: "classic", fonts: "Segoe UI" },
  { id: "paper", fonts: "Cormorant Garamond · Inter" },
  { id: "obsidian", fonts: "Manrope" },
  { id: "showcase", fonts: "Unbounded · Onest" },
  { id: "monochrome", fonts: "Geist Mono · Geist" },
];
const PALETTES = ["yellow", "scarlet", "violet"];

const template = (name) => readFileSync(join(SITE, "templates", name), "utf8").replace(/\r\n/g, "\n");
const withParts = (html) => html.replace(/\{\{> ([\w-]+)\}\}/g, (_, name) => withParts(template(`parts/${name}.html`).trimEnd()));
const homeTemplate = withParts(template("index.html"));
const docTemplate = withParts(template("doc.html"));
const stylesTemplate = withParts(template(STYLES_PAGE));
const widgetTemplate = withParts(template(WIDGET_PAGE));
const guideTemplate = withParts(template(GUIDE_PAGE));
const genericGuideTemplate = withParts(template("guide.html"));
const styleTemplate = withParts(template("parts/style.html"));
const palettes = template("parts/palettes.html").trimEnd();
const themeScript = template("parts/theme.js").trimEnd();
const read = (lang) => JSON.parse(readFileSync(join(SITE, "i18n", `${lang}.json`), "utf8"));
const en = read("en");
const problems = [];

// file: "" for the home page, "styles.html", "widget.html", "privacy.html" or "terms.html" for the others
const dir = (lang) => (lang === "en" ? "" : `${lang}/`);
const outPath = (lang, file = "") => dir(lang) + (file || "index.html");
const pageUrl = (lang, file = "") => `${BASE_URL}/${dir(lang)}${file}`;
// relative link from a page in language `from` to the same page in language `to`
const rel = (from, to, file = "") => (from === "en" ? "" : "../") + dir(to) + file || "./";

const hreflangLinks = (file) =>
  CODES.map((l) => `  <link rel="alternate" hreflang="${LANGS[l].hreflang}" href="${pageUrl(l, file)}">`)
    .concat(`  <link rel="alternate" hreflang="x-default" href="${pageUrl("en", file)}">`)
    .join("\n");

const langSwitch = (current, file) =>
  CODES.map((l) => {
    const cur = l === current ? ' aria-current="page"' : "";
    const rtl = LANGS[l].rtl ? ' dir="rtl"' : "";
    return `          <li><a href="${rel(current, l, file)}" lang="${LANGS[l].hreflang}" hreflang="${LANGS[l].hreflang}"${rtl}${cur}>${LANGS[l].name}</a></li>`;
  }).join("\n");

// On the English home page only: offer the visitor's browser language without redirecting (redirects hurt indexing).
const langSuggest = () => {
  const offers = Object.fromEntries(CODES.filter((l) => l !== "en").map((l) => [l, { href: `${l}/`, text: read(l).lang_suggest, close: read(l).lang_suggest_close, rtl: !!LANGS[l].rtl }]));
  return `  <div class="lang-suggest" id="lang-suggest" hidden><a></a><button type="button">×</button></div>
  <script>
  (function () {
    var offers = ${JSON.stringify(offers)};
    try { if (localStorage.getItem("lang-suggest-closed")) return; } catch (e) {}
    var langs = navigator.languages || [navigator.language || ""];
    for (var i = 0; i < langs.length; i++) {
      var code = String(langs[i]).toLowerCase().split("-")[0];
      if (code === "en") return;
      var o = offers[code];
      if (!o) continue;
      var bar = document.getElementById("lang-suggest"), a = bar.querySelector("a"), b = bar.querySelector("button");
      a.href = o.href; a.textContent = o.text; a.lang = code; if (o.rtl) bar.dir = "rtl";
      b.setAttribute("aria-label", o.close);
      b.onclick = function () { bar.hidden = true; try { localStorage.setItem("lang-suggest-closed", "1"); } catch (e) {} };
      bar.hidden = false;
      return;
    }
  })();
  </script>`;
};

// Every variant of a screenshot is on the page and styles.css shows one: so it changes with the theme and the palette
// without a script, and is right at the first paint. The browser loads a lazy image only when it is shown
const shot = (name, alt, firstShown = false) => {
  const [folder] = name.split("/");
  const [width, height] = { widget: [600, 1339], agenda: [600, 776], feeds: [1200, 933], alert: [690, 244], quick: [780, 300], strips: [480, 1266] }[folder] ?? [1600, 1000];
  const loading = (file) => (firstShown && file === `${PALETTES[0]}/${name}-dark` ? 'fetchpriority="high"' : 'loading="lazy"');
  const image = (file, variant) =>
    `<img class="${variant}" src="{{ROOT}}shots/${file}.webp" width="${width}" height="${height}" alt="${alt === "-" ? "" : `{{${alt}}}`}" ${loading(file)}>`;
  const images = ["styles", "strips"].includes(folder)
    ? ["dark", "light"].map((theme) => image(`${name}-${theme}`, `on-${theme}`))
    : PALETTES.flatMap((palette) => ["dark", "light"].map((theme) => image(`${palette}/${name}-${theme}`, `on-${theme} in-${palette}`)));
  return `<div class="shot">${images.join("")}</div>`;
};

// "Calm" keeps its name in every language, as in the app
const styleName = (id, s) => s[`style_${id}_name`] ?? "Calm";

const styleSections = (lang, s) =>
  STYLES.map(({ id, fonts, shot: picture = `styles/${id}` }) =>
    styleTemplate
      .replaceAll("{{STYLE_SHOT}}", picture)
      .replace(/\{\{shot (\S+) (\S+)\}\}/g, (_, file, alt) => shot(file, alt))
      .replaceAll("{{style_shot_alt}}", s.style_shot_alt.replace("{style}", styleName(id, s)))
      .replaceAll("{{style_shot_group}}", s.style_shot_group.replace("{style}", styleName(id, s)))
      .replaceAll("{{STYLE_ID}}", id)
      .replaceAll("{{STYLE_NAME}}", styleName(id, s))
      .replaceAll("{{STYLE_FONTS}}", fonts ?? `${s.style_new} · ${calmFont(lang)}`)
      .replaceAll("{{STYLE_TEXT}}", s[`style_${id}_text`])
      .replaceAll("{{STYLE_PALETTES}}", id === "calm" ? palettes : ""),
  ).join("\n");
const styleLinks = (s) =>
  STYLES.map(({ id }) => `          <li><a class="btn btn-secondary" href="#${id}">${styleName(id, s)}</a></li>`).join("\n");

const WEBSITE = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Calm Calendar",
  alternateName: new URL(BASE_URL).host,
  url: pageUrl("en"),
};

// "<" escaped so text can never close the script element
const ldScript = (data) => JSON.stringify(data, null, 2).replace(/</g, "\\u003c").replace(/^/gm, "  ");
const jsonLd = (lang, s) => {
  const faq = [1, 2, 3, 4, 5].map((n) => [s[`faq_q_${n}`], s[`faq_a_${n}`]]);
  faq.push([s.faq_q_6, `${s.faq_a_6_pre} myaccount.google.com/permissions${s.faq_a_6_post}`]);
  const data = [
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "Calm Calendar",
      description: s.meta_description,
      url: pageUrl(lang),
      inLanguage: LANGS[lang].hreflang,
      applicationCategory: "BusinessApplication",
      applicationSubCategory: "Calendar",
      operatingSystem: "Windows 10, Windows 11",
      softwareVersion: VERSION,
      availableLanguage: CODES.map((l) => LANGS[l].hreflang),
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      installUrl: STORE_URL,
      downloadUrl: "https://github.com/Guck111/calm-calendar/releases/latest",
      image: `${BASE_URL}/icon-512.png`,
      screenshot: ["week", "month", "quick-add", "widget"].map((n) => `${BASE_URL}/shots/yellow/${n}-dark.webp`),
      featureList: Array.from({ length: 12 }, (_, i) => s[`feature_h_${i + 1}`]),
      author: { "@type": "Person", name: "Arseni" },
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      inLanguage: LANGS[lang].hreflang,
      mainEntity: faq.map(([q, a]) => ({ "@type": "Question", name: stripTags(q), acceptedAnswer: { "@type": "Answer", text: stripTags(a) } })),
    },
  ];
  if (lang === "en") data.push(WEBSITE);
  return ldScript(data);
};

// the steps and the questions of a guide, as the page shows them
const guideJsonLd = (lang, s, html, key) => {
  const questions = [...html.matchAll(/<summary>\{\{(\w+)\}\}<\/summary><div><p>\{\{(\w+)\}\}/g)].map(([, q, a]) => [s[q], s[a]]);
  const data = [
    {
      "@context": "https://schema.org",
      "@type": "HowTo",
      name: s[`${key}_steps_title`],
      inLanguage: LANGS[lang].hreflang,
      step: [1, 2, 3].map((n) => ({ "@type": "HowToStep", position: n, name: s[`${key}_step_h_${n}`], text: s[`${key}_step_p_${n}`] })),
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      inLanguage: LANGS[lang].hreflang,
      mainEntity: questions.map(([q, a]) => ({ "@type": "Question", name: stripTags(q), acceptedAnswer: { "@type": "Answer", text: stripTags(a) } })),
    },
  ];
  return ldScript(data);
};

const source = (n, sources = {}) => (sources[n] ? ` <a href="${sources[n][0]}">{{${sources[n][1]}}}</a>` : "");
const related = (all) => {
  const files = all.filter(guideOf);
  return files.length
    ? `    <section class="wrap section" aria-labelledby="guides-title">
      <div class="section-head">
        <h2 id="guides-title">{{guides_title}}</h2>
      </div>
      <ul class="cta guides">
${files.map((file) => `        <li><a class="btn btn-secondary" href="${file}">{{${guideOf(file).key}_nav}} {{> arrow}}</a></li>`).join("\n")}
      </ul>
    </section>`
    : "";
};
const guideShot = ({ shot }) =>
  shot
    ? `    <div class="wrap week">
      <figure class="glass frame frame-large">
        {{shot ${shot[0]} ${shot[1]}}}
      </figure>
    </div>`
    : "";
const guideSide = ({ key, side, wide }) => {
  const head = `<h2 id="guide-side-title">{{${key}_side_title}}</h2>
        <p class="muted">{{${key}_side_text}}</p>`;
  if (wide)
    return `    <section class="wrap section" aria-labelledby="guide-side-title">
      <div class="section-head">
        ${head}
      </div>
      <figure class="glass frame frame-large">
        {{shot ${wide[0]} ${wide[1]}}}
      </figure>
    </section>`;
  if (!side) return "";
  return `    <section class="wrap section widget" aria-labelledby="guide-side-title">
      <div class="widget-shot${side.window ? ` agenda-shot window-shot" style="--window-width: ${side.window}px` : ""}">
        {{shot ${side.shot} ${side.alt}}}
      </div>
      <div class="widget-about">
        ${head}${side.link ? `\n        <a class="btn btn-secondary" href="${side.link[0]}">{{${side.link[1]}}} {{> arrow}}</a>` : ""}
      </div>
    </section>`;
};
// the page of a guide with its slots filled, still with the {{keys}} of its texts
const guidePage = (guide) =>
  withParts(
    genericGuideTemplate
      .replaceAll("{{GUIDE_SHOT}}", guideShot(guide))
      .replaceAll(
        "{{GUIDE_STEPS}}",
        [1, 2, 3].map((n) => `          <li><h3>{{${guide.key}_step_h_${n}}}</h3><p>{{${guide.key}_step_p_${n}}}${source(`step_${n}`, guide.sources)}</p></li>`).join("\n"),
      )
      .replaceAll(
        "{{GUIDE_POINTS}}",
        [1, 2, 3, 4].map((n) => `        <li><h3>{{${guide.key}_point_h_${n}}}</h3><p>{{${guide.key}_point_p_${n}}}</p></li>`).join("\n"),
      )
      .replaceAll("{{GUIDE_SIDE}}", guideSide(guide))
      .replaceAll(
        "{{GUIDE_FAQ}}",
        [1, 2, 3, 4]
          .map((n) => `        <details class="glass"${n === 1 ? " open" : ""}><summary>{{${guide.key}_q_${n}}}</summary><div><p>{{${guide.key}_a_${n}}}${source(`a_${n}`, guide.sources)}</p></div></details>`)
          .join("\n"),
      )
      .replaceAll("{{GUIDE_RELATED}}", related(guide.related))
      .replaceAll("{{@", `{{${guide.key}_`),
  );

/** Korean lines break between words, but the browser also breaks one after a closing quote or bracket, before the particle that
 *  belongs to it («‘참여’를»), and after # and @: a word joiner (U+2060) keeps them together. Only in the text people see: the title, the
 *  attributes and the structured data are for search engines */
const joinParticles = (html) => {
  const body = html.indexOf("<body");
  const joined = html
    .slice(body)
    .replace(/<script\b[\s\S]*?<\/script\b[^>]*>|>[^<]+/gi, (part) => (part.startsWith("<") ? part : part.replace(/([”’)#@])(?=[가-힣])/g, "$1\u2060")));
  return html.slice(0, body) + joined;
};

// fills the slots every page shares, checks nothing is left unresolved, writes the file.
// A page without translations passes its own alternates and language links
const hashes = {};
const write = (html, lang, s, file = "", { alternates = hreflangLinks(file), languages = langSwitch(lang, file) } = {}) => {
  const info = LANGS[lang];
  html = html
    .replace(/\{\{shot (\S+) (\S+)( first-shown)?\}\}/g, (_, name, alt, firstShown) => shot(name, alt, Boolean(firstShown)))
    .replace(/\{\{CURRENT_(\w+)\}\}/g, (_, name) => (file === `${name.replace("_", "-")}.html` ? ' aria-current="page"' : ""))
    .replaceAll("{{THEME_SCRIPT}}", themeScript.replace(/^/gm, "  "))
    .replaceAll("{{FONT}}", calmFont(lang).toLowerCase())
    .replaceAll("{{HTML_LANG}}", info.hreflang)
    .replaceAll("{{HTML_DIR}}", info.rtl ? "rtl" : "ltr")
    .replaceAll("{{CANONICAL}}", pageUrl(lang, file))
    .replaceAll("{{OG_LOCALE}}", info.locale)
    .replaceAll("{{ROOT}}", lang === "en" ? "" : "../")
    .replaceAll("{{STORE_URL}}", STORE_URL)
    .replaceAll("{{STORE_ID}}", STORE_ID)
    .replaceAll("{{ANALYTICS}}", ANALYTICS)
    .replaceAll("{{HREFLANG_LINKS}}", alternates)
    .replaceAll("{{LANG_SWITCH_LINKS}}", languages)
    .replaceAll("{{GUIDE_LINKS}}", GUIDES.map((guide) => `          <li><a href="${guide.file}"${guide.file === file ? ' aria-current="page"' : ""}>{{${guide.key}_nav}}</a></li>`).join("\n"));
  for (const [key, value] of Object.entries(s)) html = html.replaceAll(`{{${key}}}`, value);
  html = html.replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, "\n\n"); // collapse blank lines left by empty slots
  if (lang === "ko") html = joinParticles(html);

  const leftover = html.match(/\{\{[^}]+\}\}/g);
  if (leftover) problems.push(`${outPath(lang, file)}: unresolved ${[...new Set(leftover)].join(", ")}`);

  mkdirSync(dirname(join(SITE, outPath(lang, file))), { recursive: true });
  writeFileSync(join(SITE, outPath(lang, file)), html);
  hashes[outPath(lang, file)] = createHash("sha256").update(html).digest("hex").slice(0, 16);
  console.log("wrote site/" + outPath(lang, file));
};

const docDates = {};
for (const lang of CODES) {
  const s = read(lang);
  for (const key of Object.keys(en)) if (!(key in s)) problems.push(`${lang}.json: missing "${key}"`);
  for (const key of Object.keys(s)) if (!(key in en)) problems.push(`${lang}.json: unknown "${key}"`);

  write(
    homeTemplate
      .replaceAll("{{LANG_SUGGEST}}", lang === "en" ? langSuggest() : "")
      .replaceAll("{{JSON_LD}}", jsonLd(lang, s)),
    lang, s);

  write(
    stylesTemplate
      .replaceAll("{{STYLE_LINKS}}", styleLinks(s))
      .replaceAll("{{STYLE_SECTIONS}}", styleSections(lang, s)),
    lang, s, STYLES_PAGE);

  write(widgetTemplate, lang, s, WIDGET_PAGE);

  const installGuide = withParts(guideTemplate.replaceAll("{{GUIDE_RELATED}}", related(guideOf(GUIDE_PAGE).related)));
  write(installGuide.replaceAll("{{JSON_LD}}", guideJsonLd(lang, s, installGuide, "gd")), lang, s, GUIDE_PAGE);
  for (const guide of GUIDES.filter((g) => g.file !== GUIDE_PAGE)) {
    const page = guidePage(guide);
    write(page.replaceAll("{{JSON_LD}}", guideJsonLd(lang, s, page, guide.key)), lang, s, guide.file);
  }

  for (const doc of DOCS) {
    const file = `${doc}.html`;
    const body = readFileSync(join(SITE, "i18n", "docs", `${doc}.${lang}.html`), "utf8").replace(/\r\n/g, "\n").trimEnd();
    // translations must carry the same effective date as the English original
    const date = body.match(/<time datetime="([\d-]+)"/)?.[1];
    if (!date) problems.push(`docs/${doc}.${lang}.html: no <time datetime>`);
    else if (lang === "en") docDates[doc] = date;
    else if (date !== docDates[doc]) problems.push(`docs/${doc}.${lang}.html: date ${date}, English has ${docDates[doc]}`);
    write(
      docTemplate
        .replaceAll("{{DOC_TITLE}}", s[`${doc}_title`])
        .replaceAll("{{DOC_DESCRIPTION}}", s[`${doc}_description`])
        .replaceAll("{{DOC_BODY}}", body.replace(/^(?=.)/gm, "      ")),
      lang, s, file);
  }
}

// "What's new": the released versions of CHANGELOG.md, English only. Its language links lead to the home pages
const releases = releasesOf(readFileSync(join(ROOT, "CHANGELOG.md"), "utf8"));
const whatsNewBody = `<header class="doc-head" id="top">
  <h1>What's new in Calm Calendar</h1>
  <p class="doc-meta">What changed in each version of the app, newest first.</p>
  <p class="cta">
    <a class="btn btn-primary" href="{{STORE_URL}}?cid=website">
      {{> store-icon}}
      {{cta_store}}
    </a>
  </p>
</header>

${releasesHtml(releases)}`;
write(
  docTemplate
    .replaceAll("{{DOC_TITLE}}", "What's new")
    .replaceAll("{{DOC_DESCRIPTION}}", "What changed in each version of Calm Calendar for Windows: new features, changes and fixes.")
    .replaceAll("{{DOC_BODY}}", withParts(whatsNewBody).replace(/^(?=.)/gm, "      ")),
  "en", en, WHATS_NEW,
  {
    alternates: ["en", "x-default"].map((code) => `  <link rel="alternate" hreflang="${code}" href="${pageUrl("en", WHATS_NEW)}">`).join("\n"),
    languages: langSwitch("en", ""),
  });

const LASTMOD = join(SITE, "lastmod.json");
const BUILT = ["", STYLES_PAGE, WIDGET_PAGE, ...GUIDES.map((g) => g.file), ...DOCS.map((d) => `${d}.html`)];
const dates = datesOf(
  existsSync(LASTMOD) ? JSON.parse(readFileSync(LASTMOD, "utf8")) : {},
  Object.fromEntries([
    ...BUILT.flatMap((file) => CODES.map((l) => [outPath(l, file), hashes[outPath(l, file)]])),
    [outPath("en", WHATS_NEW), hashes[outPath("en", WHATS_NEW)]],
  ]),
  TODAY,
);
writeFileSync(LASTMOD, `${JSON.stringify(dates, null, 2)}\n`);

// sitemap: every language version of a page lists all its alternates
const sitemapEntries = (file) => {
  const alternates = CODES.map((l) => `    <xhtml:link rel="alternate" hreflang="${LANGS[l].hreflang}" href="${pageUrl(l, file)}"/>`)
    .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${pageUrl("en", file)}"/>`)
    .join("\n");
  return CODES.map((l) => `  <url>\n    <loc>${pageUrl(l, file)}</loc>\n    <lastmod>${dates[outPath(l, file)][1]}</lastmod>\n${alternates}\n  </url>`).join("\n");
};
writeFileSync(join(SITE, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${BUILT.map(sitemapEntries).join("\n")}
  <url>
    <loc>${pageUrl("en", WHATS_NEW)}</loc>
    <lastmod>${dates[outPath("en", WHATS_NEW)][1]}</lastmod>
  </url>
</urlset>
`);
console.log("wrote site/sitemap.xml");

if (problems.length) {
  console.error("\nProblems:\n" + problems.join("\n"));
  process.exit(1);
}
