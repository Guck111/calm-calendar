# Calm Calendar

A Google Calendar app for Windows: Tauri 2 (Rust), React, TypeScript, Effector. Six windows: main, widget, tray agenda, quick add, settings, alert.

## Layout

- `@/` in an import is `src/`. `src/shared/lib`: pure logic (dates, recurrence rules, quick add parser). `src/shared/api`: Google (reading: `calendar.ts`; saving and deleting: `event-*.ts`; "this and following": `series/`), the bridge to Rust, events between windows.
- `src/model`: state (Effector). `src/ui`: components. `src/app`, `src/widget`, `src/agenda`, `src/quick`, `src/settings`, `src/alert`: the windows.
- `src-tauri/src`: sign-in, the proxy to Google, windows, reminders, statistics. `analytics/`: the statistics service (Cloudflare Worker, D1). `site/*.html` is built by `scripts/build-site.mjs`: change the sources, not the pages.

## Commands

- `npx vitest run <file>`: tests of one file. `npm test`: all unit tests.
- `npm run typecheck`, `npx tsc -p e2e`: types (the first one also learns the classes of a changed `.module.css`). `npm run lint`: code rules; `-- --update` after fixing an old violation. `npm run knip`: unused code. `npm run test:ui -- <file>`: interface tests on mock data.
- In `src-tauri`: `cargo test`, `cargo clippy --all-targets -- -D warnings`. In `analytics`: `npm test`, `npm run typecheck`.

## Rules

- Look for an existing helper before writing a new one. New logic goes into a module of its own: a file above the line limit does not grow. A function above the complexity limit is simplified first when it has to be changed.
- Moving code and changing behavior are separate PRs.
- First the rule in one sentence, then the code: a solution that does not fit into one is too complex. Of two, take the simpler one, even if it covers less. The app does not guess for the person: in doubt it changes nothing and says so. A second serious bug in the same place means that the rule is wrong: stop patching, propose another rule, not one more case.

## Changing the rules

- One rule, one place: what holds for all code is here, what holds for one part of it is in `.claude/rules/`. A change that makes a rule untrue updates it in the same PR.
- A new rule only for a mistake that repeated, two lines per release at most. First try to replace an old line; a file stays under 40 lines. What CI checks needs no rule.

## Documents

- `docs/features.md`: what the app does. `docs/regression.md`: every check before a release. Both are long: search for the section. A changed feature updates both and "Unreleased" in `CHANGELOG.md`. Bugs: GitHub Issues, labels in `CONTRIBUTING.md`. Work on a bug with a card starts with its status `In progress` (`gh api -X PATCH repos/Guck111/calm-calendar/issues/<n> -f status="In progress"`); the PR says `Fixes #n`, or `Part of #n` when a person reported the bug or only a part is fixed.
- `README.md`, "Checks": how each kind of test runs. `docs/security-operations.md`: releases and incidents. A link to the Store for people (post, README, site) always names its channel: `https://apps.microsoft.com/detail/9N5HZ8P1QRMW?cid=<channel>` (`telegram`, `github`, `reddit`, `website`).

## Language

- Code comments, test names (`describe` / `it` / `test`), log and error messages for developers, and commit messages are in English.
- Russian (and Ukrainian, Belarusian) appears only in user-facing data:
  - UI dictionaries in `src/shared/i18n/*.ts` and `src-tauri/src/i18n.rs`;
  - quick-add parser word lists and patterns in `src/shared/lib/quick-*.ts`; the texts of the statistics dashboard in `analytics/src/texts.ts`;
  - test inputs and expected values that exercise those locales and parsers, and the Russian demo data in `src/shared/api/mock.ts`.
