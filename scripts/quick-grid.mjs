// npm run test:quick: every phrase of the quick add grid (src/shared/lib/quick-grid.test-utils.ts), read by the parsers
// of the working tree and by those of the last release. Fails when a phrase the release read right is read wrong now, or
// when its day or its hour was right and is not any more, whatever is in the title.
// npm run test:quick -- v0.22.3 origin/main: compare with these commits, and each of them is a measure. So what main reads
// better than the last release is not lost unseen.
// Korean has millions of phrases, all of them must be read right, and every 19th is read: KOREAN_STEP=1 reads them all.
// The phrases read wrong are written to reports/quick-grid.txt.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "vite";

const LIB = "src/shared/lib";
const OLD = "reports/quick-grid";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

const KOREAN_STEP = Number(process.env.KOREAN_STEP ?? 19);

const asked = process.argv.slice(2);
const refs = asked.length ? asked : [git("describe", "--tags", "--abbrev=0", "--match", "v*").trim()];

/** the parsers of a commit, beside the rest of the code as it is now */
function parsersOf(ref, i) {
  const folder = `${OLD}/${i}`;
  mkdirSync(folder, { recursive: true });
  const files = git("ls-tree", "--name-only", ref, `${LIB}/`).split("\n").filter((file) => /\/quick[^/]*(?<!\.test|\.test-utils)\.ts$/.test(file));
  for (const file of files) {
    // the alias "@/" works only for the files of src
    const text = git("show", `${ref}:${file}`)
      .replace(/from "\.\/(?!quick)/g, `from "/${LIB}/`)
      .replace(/from "(?:\.\.|@\/shared)\//g, 'from "/src/shared/');
    writeFileSync(`${folder}/${file.slice(LIB.length + 1)}`, text);
  }
  return `/${folder}/quick.ts`;
}

rmSync(OLD, { recursive: true, force: true });
const server = await createServer({ server: { middlewareMode: true, ws: false, watch: null }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
const wrong = [];
try {
  const { GRID_LANGS, edgesOf, gridOf, mistakeIn, startsRight } = await server.ssrLoadModule(`/${LIB}/quick-grid.test-utils.ts`);
  const { koreanPhrases } = await server.ssrLoadModule(`/${LIB}/quick-grid-ko.test-utils.ts`);
  const { parseQuick } = await server.ssrLoadModule(`/${LIB}/quick.ts`);
  const others = [];
  for (const [i, ref] of refs.entries()) {
    const { parseQuick: parse } = await server.ssrLoadModule(parsersOf(ref, i));
    others.push({ parse, knowsKorean: existsSync(`${OLD}/${i}/quick-ko.ts`) });
  }
  /** a measure found the day or the hour, though not all of the phrase, and now it is lost */
  const losesStart = (then, now, phrase) => {
    const [was, is] = [then, now].map((parse) => startsRight(parse, phrase));
    return (was.day && !is.day) || (was.hour && !is.hour);
  };
  const losesAny = (phrase) => others.some(({ parse }) => losesStart(parse, parseQuick, phrase));
  const only = process.env.QUICK_LANGS?.split(",");
  const table = {};
  let worse = 0;
  for (const lang of [...GRID_LANGS, "ko"].filter((l) => !only || only.includes(l))) {
    const row = { phrases: 0, ...Object.fromEntries(refs.map((ref) => [ref, 0])), now: 0, worse: 0, edges: 0, "start lost": 0 };
    for (const phrase of lang === "ko" ? koreanPhrases(KOREAN_STEP) : gridOf(lang)) {
      row.phrases++;
      const before = others.map(({ parse, knowsKorean }) => (lang !== "ko" || knowsKorean) && mistakeIn(parse, phrase) === null);
      before.forEach((right, i) => (row[refs[i]] += Number(right)));
      const mistake = mistakeIn(parseQuick, phrase);
      if (mistake === null) row.now++;
      else wrong.push(`${lang} ${before.includes(true) ? "WORSE" : "wrong"} ${mistake}`);
      if (mistake === null) continue;
      if (before.includes(true) || lang === "ko") row.worse++;
      else if (losesAny(phrase)) {
        row["start lost"]++;
        wrong.push(`${lang} START ${mistake}`);
      }
    }
    // these are not read whole by any version, so only a loss counts
    for (const phrase of lang === "ko" ? [] : edgesOf(lang)) {
      row.edges++;
      if (!losesAny(phrase)) continue;
      row["start lost"]++;
      wrong.push(`${lang} START ${mistakeIn(parseQuick, phrase)}`);
    }
    worse += row.worse + row["start lost"];
    table[lang] = row;
  }
  console.table(table);
  if (worse) process.exitCode = 1;
} finally {
  await server.close();
  rmSync(OLD, { recursive: true, force: true });
}
writeFileSync("reports/quick-grid.txt", wrong.join("\n"));
