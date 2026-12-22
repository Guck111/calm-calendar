import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { mergeConfig, type Plugin } from "vite";
import base from "../vite.config";

const here = dirname(fileURLToPath(import.meta.url));
const lang = process.env.PROMO_LANG ?? "";
const dictionary = join(here, "dictionaries", `${lang}.ts`);
if (!existsSync(dictionary)) throw new Error(`No promo mock for language "${lang}": ${dictionary}`);

const promoMock = (): Plugin => ({
  name: "promo-mock",
  enforce: "pre",
  resolveId(source, importer) {
    if (source === "promo-dictionary") return dictionary;
    if (source === "./mock" && importer?.replace(/\\/g, "/").endsWith("/shared/api/bridge.ts")) return join(here, "mock.ts");
  },
});

export default (env: Parameters<typeof base>[0]) => mergeConfig(base(env) as never, { plugins: [promoMock()] });
