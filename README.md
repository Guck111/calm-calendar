# Calm Calendar — Google Calendar app for Windows

**A free, ad-free desktop calendar for Windows 10 and 11 that works with your Google Calendar.** Day, week, month and schedule views, a desktop widget, quick add from one line in 14 languages, Google Tasks next to your events, a Join button for Google Meet, Zoom and Teams, reminders as Windows notifications and a tray agenda.

[![Latest release](https://img.shields.io/github/v/release/Guck111/calm-calendar?label=download&color=4f7cff)](https://github.com/Guck111/calm-calendar/releases/latest)
[![Checks on main](https://github.com/Guck111/calm-calendar/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/Guck111/calm-calendar/actions/workflows/ci.yml?query=branch%3Amain+event%3Apush)
[![Line coverage of the unit tests](https://img.shields.io/endpoint?url=https%3A%2F%2Fcalmcalendar.co.uk%2Fbadges%2Fcoverage.json)](#what-the-two-percentages-mean)
[![Mutation score](https://img.shields.io/endpoint?url=https%3A%2F%2Fcalmcalendar.co.uk%2Fbadges%2Fmutation.json)](#what-the-two-percentages-mean)
[![Windows 10 | 11](https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4)](https://github.com/Guck111/calm-calendar/releases/latest)
[![License: PolyForm Shield 1.0.0](https://img.shields.io/badge/license-PolyForm%20Shield%201.0.0-blue)](LICENSE)

**[⬇ Get it from Microsoft Store](https://apps.microsoft.com/detail/9N5HZ8P1QRMW?cid=github)** · **[Installer on GitHub](https://github.com/Guck111/calm-calendar/releases/latest)** · **[Website](https://calmcalendar.co.uk)** · **[What's new](CHANGELOG.md)** · **[All features](docs/features.md)** · **[Telegram channel](https://t.me/+hEZ09zPGc-9mZDVi)**

![Calm Calendar on Windows: the week view and the desktop widget with Google Calendar events and tasks, in the light and the dark theme](docs/store/screenshot-hero.png)

[How to report a bug or send a change](CONTRIBUTING.md). Please [report security issues privately](SECURITY.md).

## Download and install

1. Install it from the [Microsoft Store](https://apps.microsoft.com/detail/9N5HZ8P1QRMW?cid=github), or download `Calm.Calendar_…_x64-setup.exe` (or the `.msi`) from the [latest release](https://github.com/Guck111/calm-calendar/releases/latest) and run it.

   From a terminal, the Store version installs with:

   ```powershell
   winget install 9N5HZ8P1QRMW
   ```
2. Click "Sign in with Google" — sign-in happens in your browser, no setup needed. The two calendar permissions are required; Tasks, files in Google Drive and guests' availability are optional, each with its own checkbox.

The app is free, has no ads and no account of its own. Your events go straight between your computer and Google and never reach us. The app sends anonymous usage statistics (a random install number, the version, the language, a few events such as "sign-in failed", the codes of failed operations and the place in the code where something failed or crashed; never the text of an error and nothing from your calendar or account), which you can turn off in Settings → Help. Turning them off sends one last message that says so. Details: [privacy policy](https://calmcalendar.co.uk/privacy.html).

### Check where an installer was built

Since version 0.20.2, GitHub keeps a signed record that the installers on the releases page were built by a workflow of this repository. To check your download, install [GitHub CLI](https://cli.github.com), sign in once with `gh auth login` (a free GitHub account) and run this in the folder of the file, with your version in place of `X.Y.Z` (or with the name of the `.msi` file):

```powershell
gh attestation verify .\Calm.Calendar_X.Y.Z_x64-setup.exe --repo Guck111/calm-calendar
```

`Verification succeeded!` means the file is the one a workflow of this repository built. How to check the version tag and the list of dependencies too: [release checklist](docs/security-operations.md#each-release).

## Why Calm Calendar

Google has no Calendar app for Windows, and the Windows Calendar and Mail apps are gone. Calm Calendar gives you Google Calendar as a real desktop app: it starts with Windows, lives in the tray, shows your day on the desktop and reminds you about meetings even when the browser is closed.

## Features

- **Views:** day, week, month and schedule; week numbers; holidays of 75 countries.
- **Events:** create, edit, drag and resize; recurring events ("this event" / "this and following"); guests, time zones, travel time.
- **Google Tasks:** your task lists in the side panel and tasks on their day; drag a task to another day, or onto a time to block an hour for it.
- **Find a time:** see whether guests are busy and pick the nearest time when everyone is free.
- **Attachments:** a Google Drive file by its link, or a file from your computer uploaded to your Drive.
- **Quick add:** type "lunch with Anna tomorrow 13:00" in one line — works in 14 languages, also from any app with `Ctrl+Alt+Space`.
- **Never miss a meeting:** a Join button for Google Meet, Zoom and Teams; Windows notifications; an optional hard-to-miss full-screen alert.
- **Desktop widget, full or compact, and tray agenda:** today and tomorrow at a glance.
- **Several Google accounts** in one window, with overlaps between them highlighted; .ics calendar subscriptions (Outlook, school, sports).
- **Free time as text** to paste into a messenger.
- **Six styles** (Calm with yellow, scarlet and violet palettes, Classic, Paper, Obsidian, Showcase, Monochrome), each light and dark, a choice of fonts, a glass effect.
- **Works offline** with the last loaded weeks; keyboard-first with a `Ctrl+K` command menu.

| Desktop widget | Quick add |
| --- | --- |
| ![Calm Calendar desktop widget showing today's Google Calendar events](site/shots/yellow/widget-light.webp) | ![Calm Calendar quick add: create a Google Calendar event from one line](site/shots/yellow/quick-add-light.webp) |

The full list, by area, is in [docs/features.md](docs/features.md). What changed in each version: [CHANGELOG.md](CHANGELOG.md).

### 14 languages

English, Russian, Ukrainian, Belarusian, Spanish, French, Portuguese, German, Japanese, Korean, Chinese (Simplified), Hindi, Arabic (right to left) and Bengali — the interface and quick add. The language follows Windows and can be changed in Settings → Language. Dates follow the region: in en-US the week starts on Sunday and times use AM/PM.

### Keyboard shortcuts

`←` `→` previous and next, `T` today, `D` `W` `M` `A` day, week, month and schedule, `N` quick add, `Ctrl+K` command menu, `Ctrl+F` or `/` search, `Esc` close a form. `Ctrl+Alt+Space` opens quick add from any app (Settings). On an event: arrows move between events, `Enter` opens, `E` edits, `Ctrl+D` duplicates, `Delete` deletes. `?` shows all shortcuts. They work with the Russian keyboard layout too.

## Development

Stack: Tauri 2 (Rust), React 19, TypeScript, Effector, CSS Modules. Dates use plain `Date` and `Intl`, no date libraries. Everything below is for building the app yourself; release builds already include the Google sign-in client.

### How sign-in works

- Sign-in happens in the system browser. The app receives the code on `127.0.0.1` and uses PKCE.
- The refresh token is stored in Windows Credential Manager (Keychain on macOS), not in a file.
- Tokens never reach the web view: the Rust side makes all Google API requests, the frontend sends only the path and parameters. Only `/calendar/v3/…`, `/tasks/v1/…` and `/drive/v3/files/…` paths are allowed. A file from the computer is picked in a system dialog opened by Rust and uploaded by Rust.
- Required scopes: `calendar.calendarlist.readonly` (calendar list) and `calendar.events` (events), plus `openid email` to show the account address.
- Optional scopes, each with its own checkbox on the consent screen: `tasks` (Google Tasks), `drive.file` (upload an attachment; the app reaches only the files it uploaded) and `calendar.events.freebusy` (guests' busy times).

### Google Cloud setup (once)

1. Open [console.cloud.google.com](https://console.cloud.google.com) and create a project.
2. APIs & Services → Library → **Google Calendar API** → Enable. For the optional features also enable **Google Tasks API** and **Google Drive API**.
3. Google Auth Platform → Branding: app name, support email and developer contact email.
4. Audience: user type **External**. Then **Publish app** to move it to "In production"; verification is not required for personal use. In "Testing" status the sign-in expires every 7 days, and only test users can sign in.
5. Data Access → Add or remove scopes: add `.../auth/calendar.calendarlist.readonly` and `.../auth/calendar.events`, and for the optional features `.../auth/tasks`, `.../auth/drive.file` and `.../auth/calendar.events.freebusy`.
6. Clients → Create client → **Desktop app** → create it and download the JSON.
7. Start the app and paste the whole JSON into the "Подключение к Google" form.

On first sign-in Google shows an "unverified app" warning: Advanced → Go to Calm Calendar. An unverified app can be used by up to 100 accounts over its lifetime.

If Publish app stays disabled even with Branding filled in, add your account under Audience → Test users. Others have reported the same issue on the Google developer forum.

The client file is stored at `%APPDATA%\com.arseni.calmcalendar\google-client.json`. For a Store build the client can be baked in at compile time with the `CALM_GOOGLE_CLIENT_ID` and `CALM_GOOGLE_CLIENT_SECRET` environment variables (repository secrets in CI). The release build also gets `CALM_STATS_KEY`, the key that signs the anonymous usage statistics; a build without it sends none.

### Building on Windows

One-time setup:

1. [Node.js](https://nodejs.org) LTS.
2. [Rust](https://rustup.rs) via `rustup-init.exe`.
3. Microsoft C++ Build Tools with the "Desktop development with C++" workload (the Rust installer offers it).
4. WebView2 ships with Windows 11.

Then:

```powershell
npm install
npm run tauri dev      # development mode
npm run tauri build    # installers in src-tauri\target\release\bundle\
```

`npm run dev:app` runs the app as `com.arseni.calmcalendar.dev`, with its own settings folder, web view data and Credential Manager entries. It runs next to the installed app and signs in through its own Google client from `%APPDATA%\com.arseni.calmcalendar.dev\google-client.json`, so development sign-ins stay out of the release client's statistics. Its window, taskbar button and exe carry a different icon (white tile, black C, red glow, `src-tauri/icons/dev/`, set in `src-tauri/tauri.dev.conf.json`), so it is not taken for the real app; the `cargo build` line below sets only the identifier and keeps the release icon. A build without the CLI: `npm run build`, then in `src-tauri` `TAURI_CONFIG='{"identifier":"com.arseni.calmcalendar.dev"}' cargo build --features tauri/custom-protocol`.

### UI development in the browser

`npm run dev` serves the interface at http://localhost:1420 with mock calendars and events (`src/shared/api/mock.ts`). Open `/?window=widget` to see the widget. Mock data is not included in the app build.

#### Debug hooks

- `CALM_DEMO_AGENDA=1 npx tauri dev` opens the tray agenda without the tray.
- `CALM_DEMO_ALERT=1 npx tauri dev` shows the hard-to-miss alert without a Google event.
- `CALM_DEMO_SLOW_WIDGET=3000 npx tauri dev` makes the window of the widget take three seconds, as on a busy computer.
- `npm run dev`, then `/?crash=1` (or `/?window=widget&crash=1`) shows the window error screen. Only in the dev server.

### Releases

Before tagging, follow [the release and recovery checklist](docs/security-operations.md). Releases need no approval: GitHub creates the three environments of the release workflow on its first run, without rules.

`main` takes changes only through pull requests, and only when these checks are green: `test`, `analytics`, `unit tests in America/Los_Angeles`, `unit tests in Asia/Kolkata` and `unit tests in Pacific/Auckland` (`ci` workflow), `ts` and `rust` (`mutation` workflow), `app` (`app-tests` workflow) and `installers` (`installers` workflow). `app` and `installers` build and run only when a pull request changes what they test, and pass at once otherwise. A pull request that changes only `docs/`, `site/` or Markdown files skips the mutation tests (`ts` and `rust` pass at once) and the interface tests and the Rust steps of `test`: it still runs the unit tests, the type checks, the unused code check (knip), the website build check and the website's browser test. Direct pushes, force pushes and deleting the branch are blocked by the "main: pull requests only" ruleset. Installers come from the `release` workflow:

1. On a branch, bump the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and move the "Unreleased" notes in `CHANGELOG.md` under the new version. The release workflow puts that section on the GitHub release page.
2. Acceptance check on that branch, before the merge. Build the app locally as close to the release as it gets: `npm run build`, then in `src-tauri`, with `CALM_GOOGLE_CLIENT_ID` and `CALM_GOOGLE_CLIENT_SECRET` set and without `CALM_STATS_KEY`, `TAURI_CONFIG='{"identifier":"com.arseni.calmcalendar.check"}' cargo build --release --features tauri/custom-protocol`. Its own identifier keeps the settings and the sign-in apart from the installed app, and such a build sends no usage statistics. It is not installed, so it has no link for the notification center: a click there is checked on an installer or a package ("Notification link" in `docs/msix.md`). Go through the changes of this version and the main flows by hand and keep screenshots. Left for a check by ear and after the release: how the sounds sound, autostart after signing in to Windows, and what exists only in the Store package (the rating button, the update over the installed version).
3. Open a pull request, merge it once the checks are green, then tag the merge commit on `main`: `git switch main`, `git pull`, `git tag v0.9.0`, `git push origin v0.9.0`.
4. In 10–15 minutes a draft release with `.exe`, `.msi`, the Store `.msix`, the `.msixupload` for Partner Center, `calm-calendar.spdx.json`, `calm-calendar.intoto.jsonl` (the provenance of the installers) and `latest.json` for the updater of the GitHub installs appears under Releases. Only the repository's owners see a draft, and the installed apps keep getting the previous release. Download the draft's `.exe` and `.msi`, install each over the previous version of its kind, check that the app opens with its settings and its sign-in, then Edit → Publish release: from then on the GitHub installs are offered the update.
5. Once the release is published, update `site/pad_file.xml` in a pull request: the version, the release date, the two installer links, the size of the `.exe` in `File_Size_Bytes` (`gh release view vX.Y.Z --json assets --jq '.assets[] | select(.name | endswith("-setup.exe")) | .size'`) with the same size in kilobytes and megabytes, and in `Program_Change_Info` what changed in a sentence or two, worded as the Store's "What's new". The release pull request leaves the file be: its merge puts the site online at once, while the installers it links come only with the publish. A test lets the file fall one release behind, not two, so the next release pull request fails if this step was missed.
6. The Microsoft Store gets the new version by hand: [docs/msix.md](docs/msix.md) → Updating the Store.

The installers from GitHub update themselves, so the `sign` job of the release workflow signs them with the updater key: the `TAURI_SIGNING_PRIVATE_KEY` secret (the private key file made by `npx tauri signer generate`, pasted as its text, without a byte order mark at the start) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The key must pair with `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`: the installed apps accept only updates signed by it. Keep the private key and its password outside the repository and outside GitHub too, for example in a password manager: without them no update can reach the installed GitHub builds, which would have to be updated by hand. Every run of the workflow checks the signatures against `tauri.conf.json` (`scripts/updater-manifest.mjs`) and fails on a key that does not pair. The key reaches only the signing step: the `build` job, which runs `npm ci`, the tests and the build, gets neither the key nor the right to write to the repository, and `sign` checks out only the files the manifest reads and runs only the Tauri CLI of the version in `package-lock.json`, installed by `npm ci` from a lock file of its own that keeps the hashes of ours (`scripts/pinned-package.mjs`). The `inventory` job produces the desktop dependency list. The separate `attest` job records provenance and binds the inventory to the installers. Only `publish`, run on a tag, may create the release.

To build without a tag: Actions → release → Run workflow. The signed installers and `latest.json` will be in that run's `calm-calendar-windows` artifact. They are official builds and send usage statistics, so they are not for the acceptance check.

### Checks

```powershell
npm run check:push     # before a push: types, lint, knip, unit and interface tests, analytics, other time zones, mutants
npm test               # dates, event layout, quick add parser, reminders, forms
npm run coverage       # the unit tests of src/ with their line coverage, in coverage/
npm run test:zones     # the tests of the change in UTC and in the time zones of CI
npm run typecheck      # types; first writes the classes of the CSS modules to .css-types/ (scripts/css-types.mjs), as npm ci does
npx tsc -p e2e         # types of the end-to-end tests
npx tsc -p promo       # types of the build for screenshots and videos
npm run lint           # code rules (oxlint) of the app, analytics/src/, e2e/ and scripts/; install analytics/ first here too
npm run knip           # unused files, exports and dependencies of the app and analytics/ (install analytics/ first: npm ci --prefix analytics); knip.ts lists the entry points
cd src-tauri; cargo test
cargo clippy --all-targets -- -D warnings   # Rust lints; CI fails on any warning
cd analytics; npm ci; npm test; npm run typecheck   # the statistics service, see analytics/README.md
```

The code rules are in `.oxlintrc.json`. The violations that were there before the rules are in `scripts/lint-old-violations.json`, by file and message, without line numbers. Files longer than the limit are there with their present size. That list only gets shorter: a new violation fails, and so does a fixed one, a shorter file or a function that got simpler, takes fewer parameters or nests less, until `npm run lint -- --update` writes it down. The command refuses to add anything. When old code moves to another file, or a partly fixed violation gets another message (a hook that misses one dependency instead of two), add `--moved`: it prints every place it adds, and no rule may get more of them in all. Complexity, file length, parameters and nesting are counted by size, not by places: two functions with 8 parameters weigh more than three with 5. Three things pass, as the total does not grow: with `--moved` a new violation in one file in place of a fixed one in another; in one file a new one in place of a fixed one with the same message; and in one file violations with a size (complex functions, say) may change, as long as, compared from the biggest down, none of the same rule is bigger than before.

On a pull request CI also compares the list with the one in `main`, so an entry added by hand fails. The list of allowed mutants ("Mutation tests") is compared the same way and grows by the same label. When the list of old violations really has to grow (a new version of oxlint finds more, say), do it in a pull request of its own that says why; an allowed mutant comes in the pull request with its code. Edit the list, and a maintainer puts the label `more old violations` on the pull request, then pushes once more, because a rerun does not see a new label.

Nested ternaries are only a warning, but their number may not grow either. An exception in the code says why: `// oxlint-disable-next-line <rule> -- <reason>`.

Property tests run inside `npm test` and `cargo test`: they feed hundreds of random inputs to the day layout, dates, dragging, recurrence rules, quick add, .ics reading (`src/shared/lib/properties.test.ts`, fast-check) and to the Google API path and feed link checks (proptest in `google.rs`, `feeds.rs`). On a failure fast-check prints the seed and the smallest failing input.

Component tests (`src/ui/*.test.tsx`) render single React components in jsdom with Testing Library and check them the way a person uses them: roles, names, clicks, keys. They are also part of `npm test`; a component with such tests is added to the Stryker `mutate` list. A component that reads the model (the event card and form, the week and month grids) runs in its own effector scope from `src/ui/app-scope.test-utils.tsx`: accounts, calendars and events are what the test gives, nothing comes from the demo data.

`npm run check:push` runs types (the app, `e2e/`, `promo/`, `analytics/`), lint, knip, unit tests of the app and of `analytics/` (install it first: `npm ci --prefix analytics`), interface tests, `test:zones` and `test:mutation:changed`, goes on after a failure and names every failed part. It opens no windows and leaves no files behind. Rust is not in it.

`npm run test:zones` runs the test files changed since `origin/main`, uncommitted and new ones too, and those that import a changed file, directly or through other files, in UTC and in the zones of the `time-zones` job of `ci.yml`. `-- --since <commit>` compares with another commit. The tests in `analytics/` are not in it.

#### What the two percentages mean

- **Line coverage**: the share of the lines of the app's TypeScript that run during the unit tests (`npm run coverage`). The interface tests, the Rust code and the statistics service are not counted. A line that runs is not yet a line that is checked, hence the second number.
- **Mutation score**: the share of small bugs planted in the app's TypeScript code that the unit tests notice ([Mutation tests](#mutation-tests)). A pull request is not merged when it falls under the minimum in `stryker.config.json`.

Both are counted from `main` by the workflows, nobody types them in.

#### Interface tests (Playwright)

`npm run test:ui` runs the UI flows in the installed Google Chrome against `npm run dev` with mock data (it starts the dev server itself, or uses one already on port 1420, even of another checkout; `check:push` takes a free port of its own, given in `UI_PORT`). The clock is fixed at Wednesday 11 November 2026, 9:50, Warsaw time, so every run sees the same week. Tests are in `e2e/ui/*.e2e.ts`: quick add in all 14 languages, the event card and form, drag and resize, recurring events, time zones, guests, travel time, free time, the views, week numbers, holidays, search, settings, sign-out, the window error screen, right-to-left Arabic and the widget page. `keyboard-walk.e2e.ts` goes through every screen of the six windows by keyboard (`walker.ts` says what it checks); a new screen is one more line of its `SCREENS`. In CI they run split across four runners on every push to `main` and on every pull request that changes more than texts. On a failure, `npx playwright show-trace test-results\…\trace.zip` replays it.

#### App tests (Edge WebDriver)

The real app on Windows, without Google: a debug build where sign-in and Google requests go to the mock data, with its own identifier `com.arseni.calmcalendar.e2e`, so the installed app, its settings and its sign-in are not touched. The tests start the app with the WebView2 remote debugging port 9339 open and attach Edge WebDriver to it. WebView2 ignores the port in an app that runs as administrator, so run the tests from a normal (not elevated) terminal; CI, where everything runs as administrator, sets the port in the machine policy.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/msedgedriver.ps1    # Edge WebDriver for the installed WebView2, again after WebView2 updates
npm run build:app-e2e                                                # debug build with mock data
npm run test:app                                                     # main window, widget, alert, tray agenda, log, first-start card, widget and launch switches, Ctrl+Z, tasks and dragging one onto a day, crashed pages, a slow start
```

Tests are in `e2e/app/*.app.mjs`. In CI (`app-tests` workflow): on pull requests that change the app, every Monday, and by hand (Actions → app-tests → Run workflow). The workflow starts on every pull request: one that doesn't change the app skips the tests, and its `app` check still counts as passed, so `app` can be a required check; on a failure the test app's log is saved as the `app-log` artifact. The tests open windows and take focus, so locally run them when the computer is free.

#### Live Google checks

The app's own code against real Google with a test account: what Google really stores after a series is edited or deleted "this and following". Mocks behave the way we wrote them, these do not.

```powershell
$env:CALM_LIVE_ACCOUNT = "<test account A>"; $env:CALM_LIVE_GUESTS = "<test account 2>"
$env:CALM_LIVE_ACCOUNT_2 = "<test account 2>"; $env:CALM_LIVE_GUESTS_2 = "<test account A>"   # may be left out, as test account 3 with _3
npm run test:live   # through a signed-in near-production build on debug port 9360 (CALM_LIVE_CDP_PORT)
```

Tests are in `e2e/live/*.live.ts`. In CI (`live-google` workflow): every Monday and by hand, only on `main`, with the test accounts' tokens from the `live-google` environment. A check that Google limits on one account ("Calendar usage limits exceeded") runs again as the next one; one limited on all of them is "not checked": exit code 2, on GitHub the job "every check ran" is red. A real failure is exit code 1 and is never repeated as another account. Setup, the safety fence and the release checklist: `docs/regression.md`.

#### Mutation tests

They check the unit tests themselves: small bugs (mutants) are planted in the code one at a time, and a mutant the tests do not notice points to a gap.

```powershell
npm run test:mutation:changed            # StrykerJS on the lines changed since origin/main, uncommitted ones too: fails if a mutant survives
npm run test:mutation -- --incremental   # StrykerJS on src/**/*.ts; report in reports/mutation/index.html
npm run test:mutation -- --incremental --concurrency 2   # with little free memory: 2 test processes, about 1.5 GB
$env:STRYKER_SHARD = 1; npm run test:mutation -- stryker.shard.config.mjs --incremental --incrementalFile reports/stryker-incremental-1.json   # one batch (0 to 17) of the full run with its own saved results
cargo install cargo-mutants --locked     # once
cd src-tauri; cargo mutants -j 2          # Rust; report in src-tauri/mutants.out
git diff --relative origin/main...HEAD --output=../changes.diff; cargo mutants --in-diff ../changes.diff; rm ../changes.diff   # Rust, the changed lines only, in src-tauri
```

`test:mutation:changed` first runs only the tests that import a changed file, then tries what survived on all the related tests, in UTC and with the list of allowed mutants, so its answer is the one CI gives: run it before each push that changes `src`. It takes 3 test processes (`-- --concurrency 2` for fewer) and leaves no files behind. `-- --since <commit>` compares with another commit.

`npm run test:quick` reads every phrase of the quick add grid (`src/shared/lib/quick-grid.test-utils.ts`: each form of a day, an hour, a range and a length in every order, 13 languages) and compares with the last release: it fails when a phrase the release read right is read wrong now, or when its day or its hour was right and is not any more, whatever is in the title. Of the Korean phrases (`quick-grid-ko.test-utils.ts`) it reads every 19th and fails on any mistake; `KOREAN_STEP=1` reads all 25 million. It takes about three minutes. Run it before each push that changes `src/shared/lib/quick*`; the unit tests read only a sample. `-- v0.22.3 origin/main` compares with these commits, each of them a measure: run it so when main already reads more than the last release. `QUICK_LANGS=es,pt` reads only these languages, the wrong phrases are in `reports/quick-grid.txt`.

What is mutated: `stryker.config.json` and `src-tauri/.cargo/mutants.toml` (window, tray and OS code in Rust is left out, and so are the thin functions that only hand data to the running app, Google, the password store or notifications: keep logic out of them). In CI (`mutation` workflow): on every pull request, TypeScript in incremental mode with a minimum score (a required check for `main`) and Rust on the changed lines only, split across up to eight runners by the number of changed lines (the `rust` check fails if a mutant there survives; without changed Rust code it passes at once); on a push to `main`, TypeScript in incremental mode to refresh the saved results; on Mondays, a full run of both. The full TypeScript run is split into 18 batches and the full Rust run into 8, 6 and 3 of them at a time, so that the other workflows have runners too. The files of each batch are listed in `scripts/stryker-shards.json`; a file that is not listed goes to a batch by its name. A pull request and a push to `main` use 6 TypeScript runners with three batches each, because every runner first runs almost all the tests. The `ts` job joins the results into one file for the next runs (`scripts/shard-results.mjs`; the files of a runner that failed or was cancelled keep their old ones): in the cache and, from `main`, for 30 days in the `stryker-results` artifact. When one batch takes much longer than the others in the Monday full run, balance them again: `gh run download <run id> -p "stryker-report-*" -D reports/full`, then `node scripts/balance-shards.mjs reports/full`. The `ts` check takes every file only from the report of the runner that owns it, and fails if a runner fails or the score of all of them together is under `thresholds.break`, and on a pull request also if a mutant in the lines it changed survived or has no test (`scripts/mutants-in-diff.mjs` lists them). Kill such a mutant with a test or write the code so that it is gone. Only an equivalent mutant, one that changes nothing a test could see, gets the Stryker directive `// Stryker disable next-line <mutator>: <why it is equivalent>` above its line: the one kind of comment allowed in the code. When that would also hide a mutant of the same mutator on the same line that a test catches, the mutant goes into `scripts/allowed-mutants.json` instead (below). Stryker keeps the old result of a mutant that survived or had no test until a test newly covers it, and a test that kills a static mutant (code that runs while a module loads) never counts as covering it: so each runner first drops these results from its saved ones for the files a pull request changes, or on a push to `main` for the files changed since the previous push (`scripts/forget-stale-results.mjs`), and those mutants are tested again. A change of tests alone, or a run on `main` that was cancelled or failed, leaves such a result in place until the Monday run.

The list of allowed mutants, `scripts/allowed-mutants.json`: a survivor in a changed line passes only if it matches an entry, and only as many times as the entry says. An entry holds the code line, the mutator, the original and the replacement as Stryker reports them, `times`, and `why` nobody can see the difference. It has no file and no line number, so it moves with the code; when the line alone does not say which place is meant, `in` names the function around it. `npm run lint` fails on an entry whose line is no longer in the code: take it off. The score counts allowed mutants as survivors.

With little free memory, keep `-j 2` and don't build the crate elsewhere while it runs: each job builds its own copy of the crate.

### Project layout

```
src/
  app/          root component, timers, keyboard shortcuts
  model/        Effector: auth, view, calendars, events, editor, quick add, reminders, search, tasks, find a time, uploads
  shared/api/   bridge to Rust, Google Calendar, Tasks and Drive APIs, guests' availability, .ics feeds, mock data, events between windows
  shared/lib/   dates, overlapping event layout, quick add parser, drag math, theme, glass
  ui/           components and CSS Modules
  widget/       widget window with its own small model
src-tauri/src/
  oauth.rs      browser sign-in, PKCE, tokens
  google.rs     proxy to the Google APIs: Calendar, Tasks and single Drive files
  drive.rs      upload of a file from the computer to Google Drive
  feeds.rs      .ics calendar subscriptions
  config.rs     OAuth client, account, widget and app settings
  desktop.rs    windows, autostart, glass effect
  tray.rs       the tray icon, its menu and what Windows knows it by
  pages.rs      a window whose page crashed is brought back; revive.rs decides how, place.rs keeps its place,
                held.rs what other windows asked of it meanwhile, resent.rs a deletion it sends again
  tray_mark.rs  the tray icon: the small mark in the palette of the chosen style
  reminders.rs  reminder schedule and Windows notifications
  telemetry/    anonymous usage statistics: the list of events (catalog), install id and queue (state),
                errors and crashes (failures), sending (sender)
analytics/      the statistics service: a Cloudflare Worker with a D1 database and the dashboard page
assets/
  icon.png        source for the app icons (npx tauri icon assets/icon.png)
  icon-small.svg  the mark for 16–32 px, where the thin ring of icon.png disappears: icon.ico takes its
                  16, 24 and 32 px layers and 32x32.png from src-tauri/icons/tray/yellow-16/24/32.png,
                  Square30x30Logo and Square44x44Logo from npx tauri icon assets/icon-small.svg
```

## License

[PolyForm Shield 1.0.0](LICENSE) © 2026 Hushwhale™

You may use, change and build the code for any purpose except providing a product that competes with Calm Calendar or with another product the author makes with this code, for example a free copy in an app store. Providing includes a website or service, not only a published app.

The license does not cover the name "Calm Calendar", the icon or the screenshots: all rights to them are reserved, see [NOTICE](NOTICE).
