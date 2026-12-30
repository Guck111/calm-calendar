# Website

Everything the Calm Calendar website needs, ready to hand to a designer or to Claude Design.

## Images

| File | Size | Use |
|---|---|---|
| `shots/<palette>/<name>-dark.webp`, `-light.webp` | 1600×1000 | The Calm style in `yellow`, `scarlet` and `violet`: `week`, `month`, `event`, `schedule`, `quick-add` |
| `shots/<palette>/widget-dark.webp`, `-light.webp` | 600×1339, transparent corners | Desktop widget in Calm |
| `shots/<palette>/agenda-dark.webp`, `-light.webp` | 600×776 | The agenda at the tray icon in Calm, for the install guide |
| `shots/styles/<style>-dark.webp`, `-light.webp` | 1600×1000 | `classic`, `paper`, `obsidian`, `showcase`, `monochrome` |
| `shots/strips/<style>-dark.webp`, `-light.webp` | 480×1266 | The left edge of the same five windows, for the previews of the home page |
| `shots/week-og.jpg` | 1600×1000 | Open Graph image of the home page and the Styles page: the dark week as JPEG, which every messenger can show |
| `icon.png` | 256×256 | The app icon |
| `icon-512.png` | 512×512 | Open Graph image of the documents, large logo |
| `apple-touch-icon.png` | 180×180 | `<link rel="apple-touch-icon">` |
| `favicon.ico`, `favicon-32.png` | 16–256, 32×32 | Favicon |

The mark in the header and the hero is drawn in the page (`templates/parts/lamp.html`), so it takes the colors of the theme and the palette.

Screenshots are taken at 2× from the real interface with English sample data (no real accounts), with the clock set to Wednesday 9:50 AM of the current week, then made smaller. To retake them all, run `node scripts/retake-screenshots.mjs site`: it starts and stops its own dev server and takes about 5 minutes. `node scripts/retake-screenshots.mjs site strips` retakes only those whose names start so.

## Look

The site wears the app's Calm style. `styles.css` has the tokens (three palettes, each dark and light through `light-dark()`) and the shared classes; `styles-page.css` is only for the Styles page.

- **Theme:** dark at first, whatever Windows is set to; the round button in the header switches it. **Palette:** yellow at first; the swatches on the home page and the Styles page change it. Both are classes on `<html>` (`t-dark`/`t-light`, `p-yellow`/`p-scarlet`/`p-violet`), kept in `localStorage` (`theme`, `palette`) and set by a small script in the head (`templates/parts/theme.js`) before the page is drawn. The rest of the behavior is in `site.js`.
- **Screenshots:** every variant is in the page and CSS shows the one that fits. All of them are lazy, so the browser loads only what it shows. In a template write `{{shot <file> <alt key>}}`, with `-` for no description.
- **Fonts:** in `fonts/`, copied from the `@fontsource-variable/*` packages (license in `fonts/LICENSE.txt`); nothing is loaded from other sites. Jost is the font of the site. It has no Ukrainian and Belarusian letters, so text in these two languages is set in Manrope, as in the app. Other scripts use the system's fonts.
- `e2e/ui/site.e2e.ts` measures the drawn pages: contrast in every theme and palette, phone width in every language, what is loaded.

## Texts

The pages are built from HTML fragments in `i18n/docs/` (see Languages below); they are the only source of the policy and the terms.

| Source | Page |
|---|---|
| `i18n/docs/privacy.<lang>.html` | `privacy.html`, `<lang>/privacy.html` — required by Google verification and the Microsoft Store |
| `i18n/docs/terms.<lang>.html` | `terms.html`, `<lang>/terms.html` — optional "Terms of service link" in Google Branding |
| `CHANGELOG.md` in the repository root | `whats-new.html` — what changed in each released version, English only |

The English versions are authoritative: every translation says so at the top, with a link to the English page. `/privacy.html` and `/terms.html` must keep their addresses, because they are registered with Google OAuth and the Microsoft Store.

## Requirements the site must meet

Google checks the home page during OAuth verification:

- the page is public, without sign-in, and the name "Calm Calendar" matches the OAuth consent screen;
- it explains what the app does and why it asks for Google Calendar access;
- it links to the privacy policy, which lives on the same domain;
- the domain is verified in Google Search Console by the account that owns the Google Cloud project. A shared domain such as `github.io` is often rejected, so connect a domain of your own.

## Languages

Every page exists in all 14 app languages: English at the root (`index.html`, `styles.html`, `widget.html`, `google-calendar-desktop.html`, `privacy.html`, `terms.html`, also `x-default`) and the others in `<lang>/` (`/ru/`, `/ru/privacy.html`, …). Do not edit these files by hand: they are generated.

- Home page, Styles page, the page of the desktop widget and the install guide: layouts `templates/index.html`, `templates/styles.html`, `templates/widget.html` (its texts are the keys `wp_*`) and `templates/google-calendar-desktop.html` (keys `gd_*`; the home page links to it from its download section), texts `i18n/<lang>.json` (same keys in every file). The names of the styles are those of the app (`settings.styles` in `src/shared/i18n/*.ts`), a test compares them; "Calm" is the same in every language.
- The other guides (`google-tasks.html`, `multiple-accounts.html`, `calendar-reminders.html`, `offline-calendar.html`, `outlook-calendar.html`, `quick-add.html`) share the layout `templates/guide.html`; `GUIDES` in `scripts/build-site.mjs` gives each its key prefix (`gt_*`, `ma_*`, `cr_*`, `of_*`, `ol_*`, `qa_*`), screenshots, sources and the guides it links to. The footer of every page lists all guides.
- What the pages share (head, header, footer, mark) is in `templates/parts/`, put in with `{{> name}}`. The header leads to the features, the widget, the styles, What's new and Microsoft Store; the policy and the terms are in the footer.
- Privacy Policy and Terms of Use: layout `templates/doc.html` (SEO tags), body `i18n/docs/<doc>.<lang>.html`. Section ids and links must match the English file; the effective date in `<time datetime>` must be the same in every language.
- After any change run `node scripts/build-site.mjs`: it writes all pages and `sitemap.xml`, and fails if a key is missing or a translation's date differs from the English one.
- When the English policy or terms change, update all 14 fragments and the date in each.
- Each page gets its own title and description, `canonical`, `hreflang` links to every version, and `og:locale`; the home page also gets JSON-LD (`SoftwareApplication` + `FAQPage`) in its language, the install guide `HowTo` + `FAQPage`; its `installUrl` is the Microsoft Store page (`STORE_URL` in the script, the same address as the Store button), `downloadUrl` is the installers on GitHub. The English home page also has `WebSite`: the name of the site for Google, one for the whole domain. The sitemap lists every version with its alternates. The date of a page built from templates is the day its HTML last changed: `lastmod.json` keeps a hash of each page with its date, so a rebuild without a change keeps the dates; commit it with the pages.
- "What's new" (`whats-new.html`) is built from the released sections of `CHANGELOG.md` (`scripts/lib/changelog.mjs`); "Unreleased" is left out. It exists in English only, so its `hreflang` is `en` and its language links lead to the home pages; the footer of every page links to it. Each version is a section with the id `v<version>`: the app's Settings link to `whats-new.html#v<version>`, so the address and the ids must stay. The page changes with every release: run the build after the version bump, as for `softwareVersion`.
- Visits are counted by Cloudflare Web Analytics: the build puts its beacon script at the end of every page (`ANALYTICS_TOKEN` in `scripts/build-site.mjs`, the site's token from Cloudflare → Web Analytics → Manage site). It sets no cookies and stores nothing in the browser, so the site has no cookie banner; the privacy policy describes it in the section "This website". It is the only script the pages load from another site, and a test keeps it that way.
- To count the Store installs a post brings through the site, link to any page with `?cid=<tag>` (lowercase Latin letters, digits, hyphens, up to 32): the Store links of that page get the tag instead of `website` and `website-nav`. It is not stored and does not follow to other pages.
- The English home page shows a small link to the visitor's browser language when a translation exists; there is no automatic redirect, so search engines index every version.
- After each deploy `.github/workflows/pages.yml` sends the pages whose HTML changed since its last successful run to IndexNow (Bing, Yandex, Seznam, Naver and others; Google does not take it) with `scripts/indexnow.mjs`; a manual run of the workflow sends every page of the sitemap. The key is public by design: it is in the script and in the file `<key>.txt` at the root of the site, and the two must match.
- A new language: add it to `LANGS` in `scripts/build-site.mjs`, add `i18n/<lang>.json` and `i18n/docs/{privacy,terms}.<lang>.html`, and add the folder to the copy loop in `.github/workflows/pages.yml`.
