import { relative } from "node:path";
import { touches } from "./mutants-in-diff.mjs";

let changed = new Map();
export const keepOnly = (lines) => {
  changed = lines;
};

/** Stryker's own line ranges leave out a mutant that begins before the changed lines, and CI does not */
export const strykerPlugins = [
  {
    kind: "Ignore",
    name: "changed-lines-only",
    value: {
      shouldIgnore({ node, hub }) {
        const lines = changed.get(relative(process.cwd(), hub.file.opts.filename).replaceAll("\\", "/"));
        return !node.loc || touches(node.loc, lines) ? undefined : "No changed line";
      },
    },
  },
];
