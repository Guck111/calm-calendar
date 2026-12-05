import { readFileSync } from "node:fs";
import { shardOptions } from "./scripts/stryker-shard.mjs";

export default shardOptions(
  JSON.parse(readFileSync(new URL("./stryker.config.json", import.meta.url), "utf8")),
  Number(process.env.STRYKER_SHARD),
);
