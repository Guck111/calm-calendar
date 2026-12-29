---
paths:
  - "src-tauri/**"
  - "analytics/**"
  - ".github/**"
  - "src/shared/api/**"
  - "src/shared/telemetry/**"
  - "src/shared/lib/feeds.ts"
  - "src/shared/lib/ics/**"
  - "src/shared/lib/rrule.ts"
---

# Security and the Rust side

- Tokens stay in Rust and in the Windows credential store. They never reach a page, a log, an error text or the statistics.
- A new plugin permission is granted only to the windows that use it (`src-tauri/capabilities`, checked by `scripts/desktop-permissions.test.mjs`). The app's own commands are open to every window: check the input in the command.
- The Google proxy takes only listed path prefixes and methods. Widen the list by the narrowest prefix and add a test of a refused path.
- Data from outside (.ics files, links, recurrence rules, server answers) is untrusted: limit size, number of items and computing time, and test a hostile input. New downloads use HTTPS only, redirects included.
- Logs and statistics: no event content, addresses, full links or tokens. For a feed, the site name only.
- Do not hold a lock shared by all accounts while waiting for the network. Those who waited for one refresh share its result, a failure too.
- Keep logic apart from `AppHandle`, so that a test can call it.
- `analytics/`: checking a limit and writing the count are one atomic step. SQL values only through `bind`. The size and signature are checked before parsing.
- `.github/`: Actions are pinned to a full commit SHA, permissions are set per job at the minimum, a secret is given only to the step that needs it.
- Never commit `.env*`, `.dev.vars*` or client files. The repository is public: do not describe an unfixed hole in code, a commit or a PR.
