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
- CI runs unit tests also in Los Angeles, Kolkata and Auckland time: `npm run test:zones` runs the tests of the change in those zones and UTC. Node on Windows ignores `TZ` from the shell, so the script sets it inside each process.
- In a worktree, `npm run test:ui` may silently test another checkout through a dev server on port 1420: leave it running and set `$env:UI_PORT` to a free port, the tests then start their own server.
- While working run only the tests of the change. Before a push run `npm run check:push` (everything but Rust, no windows); Rust only when its code changed. Leave full mutation runs to CI. `npm run test:app` opens windows and takes the focus, `npm run test:live` spends Google's allowance: both only when the user asks.
- A surviving mutant: kill it with a test or rewrite the code. `// Stryker disable next-line <mutator>: <reason>` only when no test could see the difference; if that would hide a caught mutant of the same line too, an entry in `scripts/allowed-mutants.json`.
- `docs/regression.md` quotes test titles, and CI compares them: rename both together.
