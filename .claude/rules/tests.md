---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/*.test.mjs"
  - "e2e/**"
  - "docs/regression.md"
---

# Tests

- First see the test fail for the right reason. A bug fix has a test that fails without it.
- Check what the user or Google sees: the text on screen, the request sent. Not internal stores, a plan object, a constant or a cache key.
- Find elements by role and label, not by a piece of a CSS class name.
- Events, series, zones: cover the clock change, a zone with a half-hour offset, a week starting on Sunday, an all-day event.
- Requests: cover no network, 403 or 429 for too many requests, a lost answer, an answer that comes late, a sign-out in the middle.
- CI runs unit tests also in Los Angeles, Kolkata and Auckland time. Node on Windows ignores `TZ` from the shell: set `process.env.TZ` in a preloaded file: `NODE_OPTIONS="--import file:///<path>/tz.mjs" npx vitest run src`.
- In a worktree, `npm run test:ui` may silently test another checkout through a dev server on port 1420. Check who listens there first; if it is another checkout, leave it running and use an untracked Playwright config with another port and `reuseExistingServer: false`.
- While working run only the tests of the change. Before a push run everything but Rust: `npm test`, types, lint, `npm run knip`, `npm run test:ui`, and for a change in `src` `npm run test:mutation:changed`; Rust only when its code changed. Leave full mutation runs to CI. `npm run test:app` opens windows and takes the focus, `npm run test:live` spends Google's allowance: both only when the user asks.
- A surviving mutant: kill it with a test or rewrite the code. `// Stryker disable next-line <mutator>: <reason>` only when no test could see the difference; if that would hide a caught mutant of the same line too, an entry in `scripts/allowed-mutants.json`.
- `docs/regression.md` quotes test titles, and CI compares them: rename both together.
