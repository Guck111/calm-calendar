import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { changedPageUrls, KEY, sitemapUrls, submission, submit, urlsToSend } from "./indexnow.mjs";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..", "site");
const ORIGIN = "https://calmcalendar.co.uk";
const NO_NETWORK = ["--import", "data:text/javascript,globalThis.fetch=()=>{throw new Error('network in a test')}"];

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

describe("sending to IndexNow", () => {
  const recorder = (status) => {
    const calls = [];
    const post = async (url, init) => {
      calls.push({ url, init });
      return new Response("answer", { status });
    };
    return { calls, post };
  };

  it("sends the pages changed in the push, or every page of the sitemap when asked for all", () => {
    expect(urlsToSend([], "site/widget.html\nsite/styles.css\n", SITEMAP)).toEqual([`${ORIGIN}/widget.html`]);
    expect(urlsToSend([], "site/de/widget.html\r\n", SITEMAP)).toEqual([`${ORIGIN}/de/widget.html`]);
    expect(urlsToSend(["--all"], "", SITEMAP)).toEqual(sitemapUrls(SITEMAP));
  });

  it("makes no request when no page changed", async () => {
    const { calls, post } = recorder(200);
    await submit([], post);
    expect(calls).toEqual([]);
  });

  it.each([200, 202])("posts the pages as JSON and takes answer %i as success", async (status) => {
    const { calls, post } = recorder(status);
    await submit([`${ORIGIN}/`], post);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.indexnow.org/indexnow");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers["Content-Type"]).toBe("application/json; charset=utf-8");
    expect(JSON.parse(calls[0].init.body)).toEqual(submission([`${ORIGIN}/`]));
  });

  it.each([400, 403, 422, 429, 500])("fails on answer %i, naming it and what IndexNow said", async (status) => {
    await expect(submit([`${ORIGIN}/`], recorder(status).post)).rejects.toThrow(`IndexNow answered ${status}: answer`);
  });

  it("run from the command line with no changed page, it ends well without a request", () => {
    const run = spawnSync(process.execPath, [...NO_NETWORK, "scripts/indexnow.mjs"], { input: "site/styles.css\nsite/shots/day.png\n", encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("no changed pages, nothing to send");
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

  it("keeps no GitHub token in the checkout, as it pushes nothing", () => {
    const checkout = jobs.indexnow.steps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout.with?.["persist-credentials"]).toBe(false);
  });

  describe("chooses what to send", () => {
    const send = jobs.indexnow.steps.find((step) => step.name === "Send changed pages to IndexNow");
    const STUBS = `
gh() { echo "gh $*" >&2; [ -z "$GH_FAILS" ] || return 1; printf '%s' "$LAST_RUN"; }
git() { echo "git $*" >&2; case "$1" in fetch) [ -z "$FETCH_FAILS" ];; diff) echo site/index.html;; esac; }
node() { echo "node $* <$(tr '\\n' ' ')>"; }
`;
    const run = (env) => {
      const result = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", STUBS + send.run], {
        env: { ...process.env, MANUAL: "false", GITHUB_SHA: "head", LAST_RUN: "base", ...env },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return { sent: result.stdout.trim(), calls: result.stderr };
    };

    it("after a push, the pages changed since the last successful run on main", () => {
      const { sent, calls } = run({});
      expect(sent).toBe("node scripts/indexnow.mjs <site/index.html >");
      expect(calls).toContain("gh run list --workflow pages.yml --branch main --status success --limit 1");
      expect(calls).toContain("git fetch --no-tags --depth=1 origin base");
      expect(calls).toContain("git diff --name-only base head");
    });

    it("on a manual run, every page, whatever ran before", () => {
      expect(run({ MANUAL: "true" }).sent).toBe("node scripts/indexnow.mjs --all <>");
    });

    it.each([
      ["no successful run before", { LAST_RUN: "" }],
      ["the list of runs failed", { GH_FAILS: "1" }],
      ["the commit of that run cannot be fetched", { FETCH_FAILS: "1" }],
    ])("every page when %s", (_, env) => {
      expect(run(env).sent).toBe("node scripts/indexnow.mjs --all <>");
    });
  });
});
