import { readFileSync } from "node:fs";
import { SHARDS, shardOptions } from "./scripts/stryker-shard.mjs";

export default shardOptions(
  JSON.parse(readFileSync(new URL("./stryker.config.json", import.meta.url), "utf8")),
  Number(process.env.STRYKER_SHARD),
  Number(process.env.STRYKER_SHARDS ?? SHARDS.length),
);
