# Calm Calendar

A Google Calendar app for Windows: Tauri 2 (Rust), React, TypeScript, Effector. Six windows: main, widget, tray agenda, quick add, settings, alert.

## Layout

- `src/shared/lib`: pure logic (dates, recurrence rules, quick add parser). `src/shared/api`: Google, the bridge to Rust, events between windows.
- `src/model`: state (Effector). `src/ui`: components. `src/app`, `src/widget`, `src/agenda`, `src/quick`, `src/settings`, `src/alert`: the windows.
- Dependencies go one way: `shared` knows nothing of `model` and `ui`, `model` knows nothing of `ui`.
- `src-tauri/src`: sign-in, the proxy to Google, windows, reminders, statistics. `analytics/`: the statistics service (Cloudflare Worker, D1).
- `site/*.html` is built by `scripts/build-site.mjs`: change the sources, not the pages.

## Commands

- `npx vitest run <file>`: tests of one file. `npm test`: all unit tests.
- `npx tsc --noEmit`, `npx tsc -p e2e`: types. `npm run knip`: unused code.
- `npm run test:ui -- <file>`: interface tests on mock data.
- In `src-tauri`: `cargo test`, `cargo clippy --all-targets -- -D warnings`.
- In `analytics`: `npm test`, `npm run typecheck`.

## Rules

- Only the main window reads from Google; the other windows get the data from it.
- "Could not read" is never "empty" and never a sign-out.
- Two writes of one event never run at the same time, and a repeated save is safe.
- Account data disappears everywhere when that account signs out.
- Data from outside is untrusted: limit its size and the work it causes.
- Tokens, event content and full links never go to logs or statistics.
- Look for an existing helper before writing a new one. New logic goes into a module of its own rather than into `src/shared/api/calendar.ts`.
- Moving code and changing behavior are separate PRs.
- A second serious bug in the same place: stop patching, explain which design allows it and propose a change.

## Changing the rules

- Rules for one part of the code are in `.claude/rules/`. A change that makes a rule untrue updates it in the same PR.
- A new rule only for a mistake that repeated, two lines per release at most. First try to replace an old line; a file stays under 40 lines. What CI checks needs no rule.

## Documents

- `docs/features.md`: what the app does. `docs/regression.md`: every check before a release. Both are long: search for the section. A changed feature updates both and "Unreleased" in `CHANGELOG.md`.
- `README.md`, "Checks": how each kind of test runs. `docs/security-operations.md`: releases and incidents.

## Language

- Code comments, test names (`describe` / `it` / `test`), log and error messages for developers, and commit messages are in English.
- Russian (and Ukrainian, Belarusian) appears only in user-facing data:
  - UI dictionaries in `src/shared/i18n/*.ts` and `src-tauri/src/i18n.rs`;
  - quick-add parser word lists and patterns in `src/shared/lib/quick-*.ts`;
  - the texts of the statistics dashboard in `analytics/src/texts.ts`;
  - test inputs and expected values that exercise those locales and parsers, and the Russian demo data in `src/shared/api/mock.ts`.
