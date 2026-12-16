// Tells IndexNow search engines (Bing, Yandex, Seznam, Naver and others) which site pages changed in a deploy.
// git diff --name-only <before> <after> | node scripts/indexnow.mjs
// node scripts/indexnow.mjs --all
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const KEY = "02c7b5bb565626ba99d9f014fcc9082a";
const ORIGIN = "https://calmcalendar.co.uk";
const ENDPOINT = "https://api.indexnow.org/indexnow";
const SITEMAP = join(dirname(fileURLToPath(import.meta.url)), "..", "site", "sitemap.xml");

export const sitemapUrls = (xml) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);

const publicUrl = (path) => `${ORIGIN}/${path.replace(/^site\//, "").replace(/(^|\/)index\.html$/, "$1")}`;

export const changedPageUrls = (paths, sitemap) => {
  const changed = new Set(paths.filter((path) => /^site\/.+\.html$/.test(path)).map(publicUrl));
  return sitemapUrls(sitemap).filter((url) => changed.has(url));
};

export const submission = (urls) => ({
  host: new URL(ORIGIN).host,
  key: KEY,
  keyLocation: `${ORIGIN}/${KEY}.txt`,
  urlList: urls,
});

export const urlsToSend = (args, changed, sitemap) =>
  args.includes("--all") ? sitemapUrls(sitemap) : changedPageUrls(changed.split(/\r?\n/), sitemap);

export const submit = async (urls, post = fetch) => {
  if (urls.length === 0) return console.log("no changed pages, nothing to send");
  const response = await post(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(submission(urls)),
  });
  if (response.status !== 200 && response.status !== 202) throw new Error(`IndexNow answered ${response.status}: ${await response.text()}`);
  console.log(`IndexNow took ${urls.length} pages:\n${urls.join("\n")}`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  await submit(urlsToSend(args, args.includes("--all") ? "" : readFileSync(0, "utf8"), readFileSync(SITEMAP, "utf8")));
}
