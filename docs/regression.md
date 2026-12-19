# Regression plan

Every check the app must pass before a release, grouped by feature. Each check says how it runs.

## Rules

- Every release adds checks for what it changed: a line in its feature's section, written in the pull request of the change or, at the latest, in the pre-release review. "Added by release" at the end lists them.
- Each check runs the cheapest way that can be trusted, in this order: Auto, Live, Claude, User. A check goes to a dearer way only when a cheaper one cannot prove it. A mock behaves the way we wrote it, so what Google really stores (series, exceptions, guests) goes to Live.
- A check that is not automated yet but can be is marked Gap. The pre-release review lists the Gaps of the features the release touched; closing one means writing the test and changing the line.
- A failing Live check stops the release like a failing CI test.
- `scripts/regression-plan.test.mjs` (in CI) checks this file: every check names a way, every named test file exists and has exactly one test or block whose title contains the quote, or one whose title is the quote in full (a test that is commented out, skipped, only planned or inside a skipped block does not count, one that runs only under a condition, `skipIf` or `runIf`, does; in Rust a `#[test]` function by its name, unless it is `#[ignore]`d and `ci.yml` does not run its file with `--ignored`), and every live Google check is listed here.

## Ways

- **Auto**: a test in CI. Unit tests (Vitest, Google mocked) and Rust tests run on every pull request in `ci.yml`, the unit tests also in three more time zones; `e2e/ui` (Playwright, the web build on mock data) in `ci.yml`; `e2e/app` (the real app, Google mocked) in `app-tests.yml`.
- **Live**: `npm run test:live`, the app's own code against real Google with test account A (see "Live Google checks").
- **Claude**: by hand on the near-production build: the pre-release acceptance check, driven over the WebView2 debug port with screenshots as proof.
- **User**: only the user can do it: the Google sign-in, how a sound sounds, anything that needs the Store-signed package or a real Windows sign-in.

## Before a release

1. CI is green on the release commit: every Auto check.
2. Live: run the live Google checks on the release commit (locally through the near-production build, or Actions → live-google → Run workflow on main). Every one must pass.
3. Claude: the acceptance check of every Claude line of the features the release touched, plus the whole Claude list for a minor or major version.
4. User: ask the user, step by step, for every User line the release touched.
5. The report names each check that ran and its result, and the Gaps that are left.

## Live Google checks

`e2e/live/*.live.ts`, run with `npm run test:live` (Vitest, config `e2e/live/vitest.config.ts`, not part of `npm test`). The tests call the app's own code (`saveEditedEvent`, `deleteOccurrence`, `listEvents`, the editor's `fromEvent` and `applyChange`); only the request to Google is real. Each test creates its own events and compares what Google then shows with what the user expects. Nothing is deleted afterwards: the test accounts keep the data for later checks. Titles start with `[live-check] <date of the run>` and say what was checked; the private fields `calmLiveCheck` and `calmLiveCase` mark the events too. A series edited or deleted by a check is used up, so each run creates new ones (about 20 series).

Safety fence (`e2e/live/fence.ts`, its test runs in CI): requests act only as `CALM_LIVE_ACCOUNT`; writes go only to that account's primary calendar and its own team calendar, one the account owns (writer access is not enough) named "Calm test team" or "Calm test team" with a number ("Calm test team 2", pattern `^Calm test team( \d+)?$` in `e2e/live/team.ts`); if the account owns several, the checks take the one without a number, else the smallest number; a guest must be the account itself or in `CALM_LIVE_GUESTS`; a write may change or delete only events the same run created, so the data of earlier runs and anything else in the account stay as they are; every write is sent with `sendUpdates=none`, so no email reaches anyone. The user's own account is never used here: checks of two accounts use test account 2 of the Google test setup. Account A shares its primary calendar and "Calm test team" with test account 2 only, never with the user's own account: the kept data would show up there.

Settings (environment variables, never in the repository):

- `CALM_LIVE_ACCOUNT`: test account A of the Google test setup, or test account 2 with its own "Calm test team 2" when Google limits account A.
- `CALM_LIVE_GUESTS`: guests the checks may add, comma separated: the other test account, never `CALM_LIVE_ACCOUNT` itself (test account 2 when the checks run as account A, account A when they run as test account 2). Not the test group: the user's own account is in it, and a guest keeps a copy of the meeting in its own calendar.
- `CALM_LIVE_CDP_PORT`: debug port of the near-production build, 9360 by default.
- In CI instead of the build: `CALM_LIVE_REFRESH_TOKEN` with `CALM_GOOGLE_CLIENT_ID` and `CALM_GOOGLE_CLIENT_SECRET`.

Locally, through the near-production build (no token leaves the computer):

1. Build the release candidate as for the acceptance check, with an identifier of its own (the current one is `com.arseni.calmcalendar.acc020`), never the acceptance build's `com.arseni.calmcalendar.check`: the live checks and the CI token then come from one build used for nothing else. Its sign-in stays in the Windows credential store under that identifier, so the user signs in to account A once, not every release. A build of its own does not keep the token alive by itself: a sign-out of account A in any build with a client of the release project revokes it (see below).
2. Start it with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9360`.
3. First time only: the user signs in to account A in it. To run as test account 2, the user signs in to test account 2 in the same build beside account A, without signing out of A. Never sign out of account A in any build with a client of the release project, the acceptance build included. After such a sign-out the user signs in to account A again in this build, and the script below runs again.
4. `npm run test:live` with `CALM_LIVE_ACCOUNT` and `CALM_LIVE_GUESTS` set.

What decides is the Google Cloud project of the client a build signs in with. Signing out sends that build's refresh token to Google's revoke endpoint (`sign_out` in `src-tauri/src/oauth.rs`), and per Google a revocation removes everything the user granted to the project and invalidates the tokens of all its clients (Google Identity, "OAuth 2.0 for iOS & Desktop Apps" → Token revocation). A build that is not a development profile takes the client from `CALM_GOOGLE_CLIENT_ID` and `CALM_GOOGLE_CLIENT_SECRET` at build time, or else from `google-client.json` in its settings folder; a development profile (`.dev`, `.e2e`) always from that file (`src-tauri/src/config.rs`). The release client, of project `calm-calendar-513719`, is in the build of step 1, the acceptance build, the Store app and the installers from GitHub. On this computer the `google-client.json` of `com.arseni.calmcalendar` and of the `.video` builds is from that project too, and the one of `.dev` from another. So signing out of account A in any build whose client is from `calm-calendar-513719`, the acceptance check included, revokes the CI token; a sign-out with a client of another project does not, but such a build's sign-in cannot feed CI either: the script checks the token with the release client, and Google refuses it.

In CI: `.github/workflows/live-google.yml`, every Monday and by hand, only on main, never for pull requests. It calls Google directly with account A's refresh token (`e2e/live/direct.ts` answers and fails the way the app's own request does). The token lives in the GitHub environment `live-google`, which only main may use. The user puts it there with `scripts/live-google-secret.ps1`: it reads the token of account A from the build's entry in the Windows credential store and passes it straight to `gh secret set`, so it never shows on screen, in a file or in a log.

```powershell
.\scripts\live-google-secret.ps1 -Account <test account A> -Guests <test account 2>
```

Without `-Identifier` it lists the builds on this computer that have a sign-in of account A, newest first with the time of the sign-in, and takes the newest outside the acceptance build (an identifier ending in `.check`), saying which: a token from an older sign-in may already be revoked. With a sign-in only in the acceptance build it stops and asks for a sign-in in the build of step 1. If the build it takes is not the build of step 1, pass that build with `-Identifier`. `-Identifier` names the build instead; the acceptance build it refuses, and with no sign-in of account A there it stops and lists the builds that have one. Before any `gh` call it asks Google for one fresh access token with the refresh token and the release client, the one the live-google workflow uses (`CALM_GOOGLE_CLIENT_ID` and `CALM_GOOGLE_CLIENT_SECRET`, as for the build; never `google-client.json` of a build, which may be another project's), and prints neither token. If Google no longer accepts the sign-in, it stores nothing and asks to sign in again in that build. It can run again over an environment that already exists. It stops at the first `gh` call that fails and prints the success line only when the environment and all three secrets are set. Signing out of account A in any build with a client of the release project revokes the CI token too (see above): run the script again after the next sign-in.

- Who can use the secret: workflows of this repository that run on main. Nobody can read it back in GitHub; a pull request from a fork gets no secrets.
- What the token can do: what account A allowed the app: its calendars and events, its tasks, the Drive files the app made, free/busy. Nothing of the user's own account.
- How to revoke it: in account A, Google Account → Security → Third-party apps → Calm Calendar → Remove access, or sign out of account A in any build with a client of the release project. Either ends the local sign-in too; sign in again and run the script again.
- Who else can read it during a run: in the `test:live` step the token is an environment variable of the Vitest process, so the code of every npm package that process loads can read it. That is why it is the token of test account A, never of the user's own account.

Not provoked on purpose: Google's 403 "rate limit exceeded". The test account shares the app's Google project quota with every user, so a burst of requests could slow the app for real people.

A new live check: a test in `e2e/live/*.live.ts` with the helpers of `e2e/live/kit.ts` (`createSeries`, `timeline`, `opened`), asserting what the user would see, and a line here.

## Checks by feature


### Google accounts and sign-in
- Sign-in with PKCE, wait is cancellable or times out. Auto: `src-tauri/src/oauth.rs` "pkce_challenge_matches_rfc_example", `src-tauri/src/oauth.rs` "sign_in_wait_returns_code_or_times_out", `src-tauri/src/oauth.rs` "sign_in_wait_can_be_cancelled", `e2e/ui/app.e2e.ts` "while waiting for the browser: open the page again or cancel".
- Copy the sign-in link while waiting. Auto: `e2e/ui/app.e2e.ts` "the sign-in link can be copied", `src/ui/Sidebar.test.tsx` "while waiting the sign-in link can be copied".
- Client taken from google-client.json in dev and e2e profiles. Auto: `src-tauri/src/config.rs` "development_and_e2e_use_their_own_client_even_with_a_build_client".
- Several accounts grouped, per-account Sign out asks twice. Auto: `e2e/ui/app.e2e.ts` "sign out", `src/shared/api/accounts.test.ts` "the same Google calendar in two accounts".
- Sign out revokes the token at Google. Gap: no test yet.
- Before the first sign-in the sign-in card lies over a calendar with examples: × and Esc close it, it stays closed after a restart, the bar above the calendar and the widget bring the sign-in back. Auto: `e2e/ui/demo.e2e.ts` "dismiss the sign-in card, edit the preview, restart and sign in", `src/app/App.test.tsx` "comes back from the bar above the calendar, wherever the side panel is", `e2e/ui/demo.e2e.ts` "a missing client does not prevent trying an example and can be configured later".
- While the sign-in card is open, nothing under it answers: hotkeys, Ctrl+K, focus; Esc closes the card and leaves a draft that came under it. Auto: `src/app/App.test.tsx` "switches off everything under the open card: the hotkeys, Ctrl+K and the focus", `src/app/App.test.tsx` "a draft that came from quick add meanwhile stays under it".
- An expired sign-in shows no examples in any window: each asks to sign in, the other windows are told once, and an open form, a draft from quick add and a typed line wait for the new sign-in. Auto: `e2e/app/demo.app.mjs` "an expired sign-in asks to sign in in every window, shows no examples and keeps a typed line", `src/shared/api/demo-session.test.ts` "informs every window once when the last account expires, and asks to sign in instead of showing examples", `src/app/App.test.tsx` "keeps a draft sent by quick add until the new sign-in", `src/quick/QuickWindow.test.tsx` "keeps the typed line until the new sign-in, and takes it off once the event is created", `src/widget/Widget.test.tsx` "a line typed in quick add waits for the new sign-in when the sign-in expires".
- A change refused because the sign-in expired says why after the new sign-in, also with its form closed. Auto: `src/app/App.test.tsx` "the reason a move failed waits for the new sign-in", `src/app/App.test.tsx` "the reason a save failed under a closed form waits for the new sign-in".
- Examples live in memory, are shared by the windows, go at sign-in and at exit, and never reach Google, the saved responses or the log of deletions. Auto: `e2e/app/demo.app.mjs` "the signed-out calendar shares examples with the widget and drops edits at sign-in", `src/shared/api/demo-race.test.ts` "does not retry a delayed write in the next session", `src/shared/api/demo.test.ts` "keeps edits and tasks out of the disk cache and discards them together", `src/model/track-events.test.ts` "deleting and undoing an example leaves the existing disk journal untouched", `src-tauri/src/demo.rs` "a_sign_in_ends_the_preview_before_any_window_refresh".
- An error of the Windows credential store other than a missing or damaged entry is not a lost sign-in. Auto: `src-tauri/src/oauth.rs` "only_a_missing_or_damaged_entry_of_the_credential_store_is_a_lost_sign_in".
- A list of accounts that could not be read (the file is locked by another program) is not a sign-out: no window shows examples, the reminders stay, the list is not written over, and the small windows read it again at their next refresh. Auto: `src-tauri/src/config.rs` "accounts_that_were_not_read_are_not_taken_for_none", `src-tauri/src/config.rs` "accounts_locked_by_another_program_are_neither_none_nor_started_anew", `src-tauri/src/reminders.rs` "accounts_that_were_not_read_change_nothing", `src/model/auth.test.ts` "a status that could not be read leaves the window signed in", `src/widget/model-flow.test.ts` "ask for the sign-in status again at a refresh while it could not be read".
- A real Google sign-in from the preview, and a real expired sign-in: access removed at Google while the app runs with a line typed in quick add. Claude: on the near-production build, after the user signs in with test account 2; what each window shows before and after, and that the typed event is created in Google.
- Dead sign-in shows "Sign in again", other accounts keep working. Auto: `src-tauri/src/oauth.rs` "a_revoked_token_or_".
- Signing in to a new account loads calendars once. Auto: `src/model/loading.test.ts` "signing in to a new account loads calendars once".
- Overlap between accounts: red edge and "Overlaps with" note. Auto: `src/ui/ScheduleView.test.tsx` "overlaps with another account are marked and named", `e2e/ui/events.e2e.ts` "shows the time, calendar, location and overlap".
- Tokens per account, the 0.4 sign-in is migrated. Auto: `src-tauri/src/oauth.rs` "a_sign_in_saved_by_the_version_before_the_update_is_still_read", `src-tauri/src/oauth.rs` "keyring_key_per_account_ignores_case".
- Two calendar permissions are required, explanatory screen. Auto: `src-tauri/src/oauth.rs` "sign_in_needs_both_calendar_permissions", `e2e/ui/app.e2e.ts` "sign-in without the calendar boxes shows what to tick, and Try again signs in".
- Optional permissions each get their own checkbox. Auto: `src-tauri/src/oauth.rs` "consent_page_asks_for_every_permission_with_its_own_checkbox", `src-tauri/src/oauth.rs` "optional_permissions_become_features".
- First-start card with widget, autostart and alert switches. Auto: `e2e/app/ux.app.mjs` "first start: the card shows the real state and turns the widget on", `e2e/ui/welcome.e2e.ts` "the card shows once".
- Refused consent ends the sign-in, success page. Auto: `src-tauri/src/oauth.rs` "refused_consent_ends_the_sign_in", `src-tauri/src/oauth.rs` "browser_gets_the_success_page_with_the_code".
- Sign-in page follows language direction. Auto: `src-tauri/src/oauth.rs` "sign_in_page_follows_the_language_direction".
- The Google sign-in itself: browser, account choice, consent screen. User: signs in to the near-production build with test account 2, not account A; never signs out of account A there, as that revokes the CI token.

### Views
- Week and Day grid with the now line. Auto: `e2e/ui/views.e2e.ts` "the now line crosses events on other days", `e2e/ui/views.e2e.ts` "the now line's glow keeps the week from scrolling sideways or past midnight", `e2e/ui/views.e2e.ts` "the now line's glow keeps the Day view from scrolling sideways".
- Today's head label, "· Today" dropped when narrow. Gap: no test yet.
- Past is dimmed, ended events are flat. Auto: `e2e/ui/views.e2e.ts` "past events are flat in Week and dimmed in Month and Schedule".
- Month fills six weeks. Auto: `src/shared/lib/date-edges.test.ts` "the month view shows six weeks".
- Month: a click on an empty spot creates an event at 9:00. Auto: `src/ui/MonthView.test.tsx` "a click on an empty spot of a day creates an event at 9:00 that day".
- A multi-day event is one bar on one line. Auto: `src/shared/lib/month.test.ts` "a bar over several days starts, goes on and ends", `src/shared/lib/month.test.ts` "a bar keeps one line".
- Month shows as many lines as fit. Auto: `e2e/ui/month.e2e.ts` "the last line of every day is whole".
- Schedule: four weeks, empty days skipped. Auto: `e2e/ui/views.e2e.ts` "schedule: four weeks by day, days without events skipped".
- Schedule: Join from 15 minutes before a call. Auto: `src/ui/ScheduleView.test.tsx` "Join appears from 15 minutes before a call until its end".
- A declined meeting is struck through in Month and Schedule. Auto: `src/ui/MonthView.test.tsx` "a meeting I declined is struck out".
- A declined meeting is struck through in Day and Week. Gap: no test yet.
- Mini month picks a day and shows the range. Gap: no test yet.
- Toolbar folds search and view tabs when narrow. Auto: `e2e/ui/narrow.e2e.ts` "1000 px: the period title is whole and the views are one menu".
- Side panel hide and show is remembered. Auto: `e2e/ui/narrow.e2e.ts` "wide window: the button hides the side panel, the choice survives a restart".
- Smallest window keeps the title whole. Auto: `e2e/ui/narrow.e2e.ts` "760 px: the toolbar fits, the period title is whole".
- Hide and show a calendar. Auto: `e2e/ui/views.e2e.ts` "hiding a calendar hides its events".
- "Updated 10:42" line. Auto: `e2e/ui/sync.e2e.ts` "the sidebar says when the calendar was updated".
- Data refreshes every 5 minutes and when the window comes to front. Gap: no test yet.
- Retry after 5 s, 15 s, 1 min, Retry button. Auto: `src/model/sync.test.ts` "retry network failures and temporary Google errors, but not access denied", `e2e/ui/sync.e2e.ts` "without a network: the saved weeks, a Retry button".
- Refusals (403, 404) are named and not retried. Auto: `src/model/sync.test.ts` "events refused for good still retry while", `src/app/App.test.tsx` "shows a load error with Retry".
- Google's 403 "rate limit exceeded" on one calendar is retried, as Google busy is; not provoked live (shared quota). Auto: `src/model/sync-integrity.test.ts` "retries when Google limits the rate of one calendar's events with a 403", `src-tauri/src/error.rs` "reaches_the_interface_as_kind_message_and_googles_reason".
- A load that failed only in part is retried without moving the time of the last sync; an account whose calendar list fails for a while keeps its events and reminders. Auto: `src/model/sync.test.ts` "retries a partially failed event load without changing the last sync time", `src/model/sync-integrity.test.ts` "keeps a failed account's schedule and retries until confirmed removal".
- A refusal is retried when another part of the same load failed only for a while. Auto: `src/model/sync.test.ts` "a refusal retries only when another part of the same load failed for a while".
- A calendar whose events Google refuses for good while the others load: the error bar names it, no retries, the sync time moves on; every account refusing its calendar list for good stops the retries. Auto: `src/model/sync-integrity.test.ts` "treats a permanent refusal to read a calendar's events as a finished sync and names the calendar", `src/model/sync-integrity.test.ts` "stops retrying once every account refuses its calendar list for good".

### Events
- Create with the button, an empty slot or quick add. Auto: `e2e/ui/events.e2e.ts` "Create opens an empty form; Save adds the event", `src/model/editor-edges.test.ts` "a clicked slot gives an hour in the first writable calendar".
- A repeated save makes no second event. Auto: `src/shared/api/lost-answers.test.ts`, `src/shared/api/calendar-write.test.ts` "a retry of a trim that already went through sends nothing".
- Card shows time, calendar, location, guests, overlaps. Auto: `e2e/ui/events.e2e.ts` "shows the time, calendar, location and overlap; Esc closes it".
- Location opens Google Maps. Auto: `src/ui/EventEditor.test.tsx` "the place opens in Google Maps", `e2e/ui/feeds.e2e.ts` "the location opens Google Maps".
- Card next to its event, right to left too. Auto: `e2e/ui/card-place.e2e.ts` "the card opens right after its event", `src/shared/lib/beside.test.ts`.
- Edit moves the card to the form in the middle. Auto: `e2e/ui/card-place.e2e.ts` "Edit moves to the form in the middle of the window".
- Reminder rows, up to five, own time. Auto: `e2e/ui/reminder.e2e.ts` "an event shows its own reminders; a third one with a custom time is saved".
- "More" opens by itself when used. Auto: `src/ui/EventEditor.test.tsx` "More is open at once for travel time".
- Move to another calendar of the same account. Auto: `src/shared/api/calendar-write.test.ts` "after a move to another calendar the event is patched in its new calendar".
- A failed save after a move repeats without the move. Auto: `src/shared/api/lost-answers.test.ts` "nothing fails: the move, then the changed fields".
- Save sends only changed fields, nothing when unchanged. Auto: `src/shared/api/calendar-write.test.ts` "only changed fields are sent; start and end always go together".
- "Check the date and time" for bad dates and the DST gap. Auto: `src/model/edge-cases.test.ts` "the hour skipped by the switch to summer time is an error", `e2e/ui/format.e2e.ts` "does not save a wrong date or time".
- Delete at once with Undo, sent to Google when the line closes. Auto: `e2e/ui/events.e2e.ts` "delete at once, Undo brings the event back", `e2e/ui/events.e2e.ts` "delete goes to Google when the Undo line closes", `e2e/app/ux.app.mjs` "Ctrl+Z in WebView2 brings a deleted event back".
- A pending delete is dropped when the series is split. Auto: `src/model/undo.test.ts` "names the following events when a deletion of one occurrence is dropped with them".
- A failed delete leaves the journal once an edit, a move, a Ctrl+K change, an answer to the invitation or an Undo of a move of that event reaches Google; a change of one occurrence keeps a failed delete of the series. Auto: `src/model/undo.test.ts` "retires only that event's failed deletion, including on disk", `src/model/undo.test.ts` "keeps a failed deletion of the series from that occurrence".
- A delete Google answers with a 403 for a rate limit stays in the journal. Auto: `src/model/undo.test.ts` "a 403 for a rate limit (%s) keeps the deletion in the log".
- Google's reason crosses the bridge, so a 403 rate limit is retried. Auto: `src/shared/api/bridge.test.ts` "Google's reason crosses the bridge".
- Two quick moves of one event reach Google in order, the last one wins. Auto: `src/shared/api/calendar-write.test.ts` "keeps the third drag behind the second and releases the queue after the last write", `src/shared/api/calendar-write.test.ts` "waits for the previous move of this event only, even on failure".
- Attach a Drive file by link, other links refused. Auto: `e2e/ui/attachments.e2e.ts` "attach a Drive file by its link, refuse other links, remove one".
- Upload from the computer. Auto: `src/ui/EventEditorUpload.test.tsx`, `src/model/upload.test.ts`, `e2e/ui/upload.e2e.ts`.
- The Windows file dialog of Upload from computer. Claude: the file name goes into the dialog with WM_SETTEXT (acceptance tooling).
- One event's color. Auto: `e2e/ui/color.e2e.ts` "pick Tomato for one event, then go back to the calendar color".
- Duplicate. Auto: `e2e/ui/duplicate.e2e.ts` "an occurrence of a series is copied as a single event", `e2e/app/keys.app.mjs` "Ctrl+D on an event opens the form of a copy".
- Drag to move, bottom edge resizes, Esc cancels. Auto: `src/ui/TimeGrid.test.tsx` "the bottom edge changes the length only", `src/ui/TimeGrid.test.tsx` "Esc cancels the drag".
- A read-only calendar and a holiday open the card only. Auto: `src/model/keyboard.test.ts` "duplicate on a holiday of the country from the settings".

### Recurring events
- Presets and an own rule. Auto: `e2e/ui/recurring.e2e.ts` "custom rule: every 2 weeks, 3 times".
- In the examples a changed series keeps its deleted and moved days, and a moved day takes the new name of its series. Auto: `src/shared/api/demo.test.ts` "keeps deleted and moved days when splitting a %s series", `src/shared/api/demo.test.ts` "renames a moved day with its series and leaves the days with their own names".
- A weekly event repeats. Auto: `e2e/ui/recurring.e2e.ts` "a new weekly event from the form repeats next week".
- One occurrence asks "This event / This and following". Auto: `e2e/ui/recurring.e2e.ts` "edit one occurrence: only that day changes", `e2e/ui/recurring.e2e.ts` "delete one occurrence".
- "This and following" splits the series. Auto: `e2e/ui/recurring.e2e.ts` "change the time of this and following: the series splits", `e2e/ui/recurring.e2e.ts` "delete this and following".
- Weekdays and the end date counted in the event's zone. Auto: `src/shared/api/calendar-series.test.ts` "splits a series whose zone the system does not know".
- A series ending before its start is refused. Auto: `e2e/ui/format.e2e.ts` "a series that ends before its start is not saved and the form says why".
- "This and following" with a new title keeps every occurrence where it was: cancelled and moved ones, COUNT, an extra date (RDATE), the third weekday of a month (BYSETPOS), in the primary and in a team calendar. Live: `e2e/live/series.live.ts` "a new title from an occurrence keeps every occurrence where it was".
- Deleting "this and following" leaves exactly the occurrences before it, for the same series. Live: `e2e/live/series.live.ts` "deleting from an occurrence leaves exactly the occurrences before it".
- "This and following" keeps what another device changed in the series meanwhile: from the first occurrence and from a later one. Live: `e2e/live/series.live.ts` "a new title from the first occurrence keeps what another device changed in the series meanwhile", `e2e/live/series.live.ts` "a new title from a later occurrence starts the new series with what another device changed meanwhile".
- A pending deletion meets a series cut elsewhere: nothing is deleted and the app says so; when the shorter series still has the occurrence, the ones before it stay. Live: `e2e/live/series.live.ts` "of an occurrence the series no longer has deletes nothing and says so", `e2e/live/series.live.ts` "deleting from an occurrence the shorter series still has leaves the ones before it and says the series changed".
- A pending delete of a series, or of one occurrence, is dropped with a note when the series is split "this and following" from an earlier day; from a later day it stays. Auto: `src/model/undo.test.ts` "from an earlier day drops the deletion, whose days moved to the new series, and says so", `src/model/undo.test.ts` "from a later day keeps the deletion", `src/model/undo.test.ts` "drops a deletion of one later occurrence too".
- A delete sent again to a series cut elsewhere before its days is not sent and the banner says so, also for one day of an all-day series. Auto: `src/model/undo.test.ts` "drops the resent deletion and shows Google's note as it is", `src/shared/api/calendar-write.test.ts` "is told for one day of an all-day series cut before it, by the day".
- A waiting "this and following" delete holds the waiting deletes of the later days of its series and settles them; a delete waiting behind this app's own trim counts as done. Auto: `src/model/undo.test.ts` "holds the later days of a series while its earlier this-and-following deletion waits", `src/shared/api/calendar-write.test.ts` "a deletion waiting behind this app's own trim of its series".
- A series ended by its number of repeats keeps that number when deleted or changed "this and following" from a day after its repeats; no new days appear. Auto: `src/shared/api/calendar-write.test.ts` "from a date added after a rule ended by a count, the old series keeps its count", `src/shared/api/calendar-write.test.ts` "ended by a count before the deleted days is not made longer", `src/shared/api/calendar-write.test.ts` "ended by a count and followed by an added date loses only that date".
- "This and following" from a series ended by its number of repeats gives the new series exactly the repeats left: added dates (RDATE) are not counted, a rule the form cannot edit gets the lower number too. Auto: `src/shared/api/calendar-write.test.ts` "is not one of its count", `src/shared/api/calendar-write.test.ts` "a counted rule the form cannot edit still loses the occurrences before the split". Live: `e2e/live/series.live.ts` "a new title from an occurrence keeps every occurrence where it was".
- "This and following" sends only the fields edited in the form and keeps what another device changed in the series. Auto: `src/shared/api/calendar-write.test.ts` "from the first occurrence only the renamed title goes to the series", `src/shared/api/calendar-write.test.ts` "from a later occurrence the new series takes the series' fresh place and guests with the new title", `src/shared/api/calendar-write.test.ts` "with nothing changed nothing is sent".
- A split carries the days changed one by one to the new series: cancelled stay cancelled, moved stay moved, own fields stay; a day that cannot be carried takes the new series back. Auto: `src/shared/api/calendar-write.test.ts` "a cancelled day stays cancelled and a moved day stays moved", `src/shared/api/calendar-write.test.ts` "a day keeps its own fields, except the ones edited in the form", `src/shared/api/calendar-write.test.ts` "if a day cannot be carried, the new series is taken back and the old one is left whole".
- An all-day series ended by a count, with a deletion or a "this and following" save chosen while the computer was in a zone far west of the one it is in now (Google keeps no zone for an all-day series): its last day is deleted, or renamed and shown once. Live: `e2e/live/series.live.ts` "deleting only its last day deletes that day", `e2e/live/series.live.ts` "a new title from its last day shows that day once, renamed".
- "This and following" keeps a field cleared on one later day cleared in the new series: Google leaves the field out of that day. Live: `e2e/live/series.live.ts` "a place and a description cleared on a later day stay cleared in the new series". Auto for every other field: `src/shared/api/calendar-write.test.ts` "had it cleared: the new series' day is cleared too". A Meet call removed from one day was checked live once (0.20.3); Google limits how often a test account may create calls, so it is no weekly check.
- Days changed one by one go to their place in the new series when the start moves to another day and the days move with it ("the 2nd Tuesday" to "the 2nd Wednesday", "the last Friday" to "the 4th Friday" and back), across a change of clocks, at a series time the computer's clock skips; a series that keeps its days (several weekdays, every day) keeps a changed day on its date and drops one on or before the new start. Auto: `src/shared/api/calendar-write.test.ts` "a cancelled day stays cancelled at its place in the new series", `src/shared/api/calendar-write.test.ts` "moves its cancelled and moved days a day later too, across a change of clocks", `src/shared/api/calendar-write.test.ts` "a series at a time the computer's clock skips on the split day still finds its days", `src/shared/api/calendar-write.test.ts` "a cancelled day of a rule that keeps its days stays on its date", `src/shared/api/calendar-write.test.ts` "a moved day of a rule that keeps its days moves the occurrence on its own date". Live: `e2e/live/series.live.ts` "a cancelled and a moved day stay on their own dates".
- A delete of a series that comes while a "this and following" save splits it waits for the split, also when the trim reached Google but its answer was lost: a later day the split moved is not deleted, the banner says so once and the statistics count it once. Auto: `src/shared/api/calendar-write.test.ts` "that comes during a split waits for it and is told the split was here", `src/shared/api/calendar-write.test.ts` "a deletion that waited for a split whose trim reached Google but lost its answer is told the split was here", `src/model/track-events.test.ts` "counts once, as dropped by the split, a deletion that waited for this app's split of its series".
- A carried day that fails in a way the app counts as temporary is tried again after 1, 2, 4 and 8 seconds. Auto: `src/shared/api/calendar-write.test.ts` "a day Google refuses for a while".
- Guests outside Google get an email about each carried day and about the old series' trim; a day where guests only answered otherwise is not carried. Auto: `src/shared/api/calendar-write.test.ts` "a cancelled day stays cancelled and a moved day stays moved", `src/shared/api/calendar-write.test.ts` "and the old one is trimmed, with an email to guests outside Google", `src/shared/api/calendar-write.test.ts` "a day where guests only answered otherwise is not carried". What an email looks like in another mail service is not checked: it needs a mailbox outside Google.
- The new series of "this and following" takes none of the guests' answers, only the account's own: Google keeps an answer sent with a new event. The account's own answer is its answer to the series, also in a team calendar, where the account is a guest Google does not mark, and with the guests edited in the form; an account that was a guest of the opened day only has no answer in the new series; the organizer of the series itself, when it was a guest of the opened day only, has accepted the new series, as Google answers a new meeting for its organizer, so Google does not ask it whether it is coming; a day it answered otherwise, also by a note or extra guests only, keeps that answer, and a day it was no guest of is not carried. Auto: `src/shared/api/calendar-write.test.ts` "the new series asks its guests again: it takes none of their answers, only the account's own". Live: `e2e/live/series.live.ts` "a guest who declined the series has not answered the new one", `e2e/live/series.live.ts` "the organizer, a guest of the opened day only, has accepted the new series when the guests are edited there", `e2e/live/series.live.ts` "a series the account declined stays declined in the new one", `e2e/live/series.live.ts` "a day the account declined stays declined in the new series", `e2e/live/series.live.ts` "an account invited to the opened day only, which it declined, has not answered the new series when the guests are edited there".
- A save again after the old series' trim went unconfirmed carries no day again and keeps the count of a rule the app cannot follow. Auto: `src/shared/api/calendar-write.test.ts` "a save again after the old series' shortening was not confirmed carries nothing more", `src/shared/api/calendar-write.test.ts` "saved again after the trim that took the added date off went unconfirmed", `src/shared/api/calendar-write.test.ts` "saved again after the trim of a counted rule the form cannot edit went unconfirmed".
- "This and following" that changed nothing keeps a failed deletion of that occurrence and is not counted in the statistics. Auto: `src/model/undo.test.ts` "'this and following' that changed nothing keeps a failed deletion of that occurrence", `src/model/track-events.test.ts` "does not count 'this and following' that changed nothing, from any day of a series".
- A counted rule the app cannot follow with every day excluded (Google gives none of its days) stays as it is; a series Google gives without its end, all-day or timed, moved a day later leaves a changed day on the new weekday. Auto: `src/shared/api/calendar-write.test.ts` "every day excluded, stays as it is", `src/shared/api/calendar-write.test.ts` "an all-day series Google gives without its end moved a day later leaves its changed day on the new weekday", `src/shared/api/calendar-write.test.ts` "a timed series Google gives without its end moved a day later leaves its changed day on the new weekday".
- A pending deletion meets a counted rule the app cannot follow (BYSETPOS) cut elsewhere: Google is asked where it ends, nothing is deleted and the app says so. Live: `e2e/live/series.live.ts` "deleting from an occurrence the shorter series no longer has deletes nothing and says so".
- A series over a change of clocks and an all-day series, renamed or deleted "this and following" from a day before the change: every occurrence stays where it was. Live: `e2e/live/series.live.ts` "a new title from an occurrence keeps every occurrence where it was", `e2e/live/series.live.ts` "deleting from an occurrence leaves exactly the occurrences before it" (cases "weekly across the change of clocks", "all-day, weekly with COUNT").

### Time zones
- Form time zone field, "Your time". Auto: `e2e/ui/features.e2e.ts` "an event in New York time: the form shows your time".
- Zone kept on edit and drag. Auto: `src/model/timezones.test.ts` "dragging keeps the event", `src/model/timezones.test.ts` "saving without edits changes neither the instant nor the time zone".
- A different end zone is kept until the zone changes. Auto: `src/model/timezones.test.ts` "the end time zone is kept as long as".
- Second time zone column in Week and Day. Auto: `e2e/ui/features.e2e.ts` "second time zone: an extra hour column in Week and Day".

### Guests and shared meetings
- Add a guest, refuse a bad address, remove. Auto: `e2e/ui/features.e2e.ts` "add, refuse a wrong address, remove; the card lists the guests".
- Answers shown, the declined guest struck out. Auto: `e2e/ui/features.e2e.ts` "answers are shown, the declined guest is crossed out".
- A long guest list scrolls inside the card. Auto: `e2e/ui/card-place.e2e.ts` "a long guest list scrolls inside the card, also from the keyboard".
- Google emails guests on create, change, delete. Auto: `src/model/travel-guests.test.ts` "new meeting with a guest and deleting a meeting with guests".
- Answer an invitation, only the own answer is sent. Auto: `e2e/ui/rsvp.e2e.ts` "answer an invitation: the answer is kept in Google".
- Only the organizer edits the guest list. Auto: `e2e/ui/features.e2e.ts` "guests of someone else".
- Guests' busy, free or no data. Auto: `src/ui/FindTime.test.tsx` "says free, busy with the busy time, or that there is no data", `e2e/ui/find-time.e2e.ts` "each guest shows whether they are busy".
- "Find a time" lists the nearest free times. Auto: `src/ui/FindTime.test.tsx` "a click on a time sets the time of the event".
- Missing free/busy permission offers Give access. Auto: `e2e/ui/find-time.e2e.ts` "is asked for access when a time is looked for".
- A meeting in two accounts is shown once, "Also in". Auto: `src/model/loading.test.ts` "of a meeting in two accounts the copy in an owned or writable calendar is kept".
- Busy unless declined in all accounts. Auto: `src/shared/lib/conflicts.test.ts` "declined in one, the other only sees it".
- Delete removes the meeting in every account. Auto: `src/shared/api/shared-delete.test.ts` "removes it from both accounts".
- An attendee's own comment and extra guests survive adding another guest. Auto: `src/shared/api/calendar-write.test.ts` "adding a guest keeps the note and the extra guests the other guests gave". User: in Google Calendar on the web signed in as test account 2 (the user signs in), answer with a note: the arrow next to "Maybe" → Add note (Google Calendar Help, "Respond to event invitations") to a meeting of account A. Claude: then, in the near-production build as account A, add a guest and save; the note stays in Google. Google Calendar has no field for the number of extra guests, so only the Auto test covers it. Gap: a live check with test account 2: it needs its own token and a safety fence that lets a run act as two accounts.
- Guests really get Google's emails about a new meeting, a change and a cancellation. User: the inbox of test account 2 after a Claude check that invites it.
- Free/busy of real accounts. Gap: a live check.
- A meeting of both test accounts: the guest deletes its copy, the organizer cancels. Claude: the near-production build signed in to both test accounts. Gap: a live check with test account 2: it needs its own token and a safety fence that lets a run act as two accounts.
- A note or an answer a guest changes while the organizer's form is open is not replaced by the older one when the organizer then changes the guest list. Auto: `src/shared/api/calendar-write.test.ts` "adding a guest sends each guest's answer, note and extra guests as Google has them now", "'this and following' from the first occurrence takes the answers the series has now". Claude: in the near-production build as account A, open the meeting. User: meanwhile, in Google Calendar on the web signed in as test account 2 (the user signs in), answer with a note: the arrow next to "Maybe" → Add note (Google Calendar Help, "Respond to event invitations"). Claude: add a guest in the open form and save; the note in Google is the new one. Gap: a live check with test account 2: it needs its own token and a safety fence that lets a run act as two accounts.
- A guest added in Google while the organizer's form is open stays after the organizer changes the guest list; a guest the organizer removed in the form stays removed. Auto: `src/shared/api/calendar-write.test.ts` "a guest added in Google stays, after the form's guests, with the answer Google has", "a guest removed in the form stays removed even if Google still has it", "a guest added in Google gets Google's email about the change even when the organizer removed all the others", "'this and following' from the first occurrence keeps a guest added to the series", "'this and following' from a later occurrence gives the new series a guest added to the series, asked again". Claude: in the near-production build as account A, open a meeting of account A. User: meanwhile, in Google Calendar on the web signed in as account A, add test account 2 as a guest and save. Claude: add another guest in the open form and save; test account 2 is still a guest in Google. Gap: a live check.
- A guest removed in Google while the organizer's form is open stays removed after the organizer changes the guest list; a guest added in the form is sent; a guest removed in Google and added again in the form is sent; "this and following" from the first occurrence keeps a guest of the opened day the series lacks, with no answer to the series, and the series' organizer, a guest of that day only, has accepted the series, while each day a guest answered otherwise gets its answers back after Google gave it the series' change, also on the next save when that failed, and a day Google no longer has or cancelled with the change is done; from a later occurrence the opened day, changed one by one, gets the guests a save of that day alone gives it. Auto: `src/shared/api/calendar-write.test.ts` "a guest removed in Google stays removed, a guest added in the form is sent", "removing the last guest elsewhere leaves only the ones added in the form", "one occurrence of a series keeps out a guest removed from that occurrence", "a guest removed in Google and added again in the form is sent", "'this and following' from the first occurrence keeps a guest of that day the series lacks, asked again", "'this and following' from the first occurrence: its organizer, a guest of that day only, has accepted the series", "'this and following' from the first occurrence with guests edited gives each day a guest answered otherwise its answers back, as Google gives every day a guest added to the series with its answer", "with guests changed in the form, the opened day gets the guests a save of that day alone gives it". Claude: in the near-production build as account A, invite test account 2 to a meeting of account A and open it. User: meanwhile, in Google Calendar on the web signed in as account A, remove test account 2 and save. Claude: add another guest in the open form and save; test account 2 is not a guest in Google. Live: `e2e/live/answers.live.ts` "the organizer and a guest who declined the first day keep their answers there, also seconds later; the series has the organizer as going", `e2e/live/answers.live.ts` "saving the same change again, as after a lost answer, sends the series nothing: Google keeps the guests as they were sent", `e2e/live/answers.live.ts` "saving a move to an earlier time again, as after a lost answer, starts no second series and sends the series nothing", `e2e/live/answers.live.ts` "after a move of the series whose answer was lost, this event alone is saved and deleted at its new id" (the answers given back and repeated saves; they need only the account's primary calendar). Gap: a live check of a guest removed in Google while the form is open.
- The guests the organizer removed get the cancellation also when the form keeps no guests; a guest added in Google while the form is open hears of a new time also when the form shows no guests. Someone else's meeting emails no one. Auto: `src/shared/api/calendar-write.test.ts` "the guests the organizer removed, all of them, get the cancellation", "a guest added in Google while the form showed none hears of a new time, with no read first", "someone else's meeting: a change of one's own reminder emails no one", "'this and following' from the first occurrence: the guests removed from the series get the cancellation", "'this and following' from the first occurrence: a guest added to the series hears of a new time", "'this and following' from the first occurrence of someone else's series emails no one". Claude: in the near-production build as account A, invite test account 2 to a meeting, then remove it in the form and save. User: the inbox of test account 2 has the cancellation. Claude: open a meeting of account A without guests. User: meanwhile, in Google Calendar on the web signed in as account A, add test account 2 as a guest and save without sending an email. Claude: change only the time in the open form and save. User: the inbox of test account 2 has the email about the new time. Gap: a live check (the email is seen only in the inbox).
- A copy of a meeting whose series was cut elsewhere is named once in the banner. Auto: `src/model/editor-edges.test.ts` "a copy of a meeting whose series was cut elsewhere is named once".

### Tasks
- Calendar/Tasks switch in the side panel, remembered. Auto: `e2e/ui/tasks.e2e.ts` "the tasks tab shows the lists of every account and is remembered".
- Subtasks indented, Add a subtask. Auto: `e2e/ui/tasks.e2e.ts` "a subtask stands indented under its task".
- "New task" adds first in the list. Auto: `e2e/ui/tasks.e2e.ts` "adds the task first in its list".
- Tick moves to Completed, delete one, Clear completed. Auto: `e2e/ui/tasks.e2e.ts` "a ticked task moves to Completed", `e2e/ui/tasks.e2e.ts` "completed tasks: delete one, clear them all".
- Clearing a completed task with its completed subtask raises no error. Auto: `src/shared/api/demo.test.ts` "clears a completed task together with its completed subtask".
- Edit in place, Delete asks twice. Auto: `e2e/ui/tasks.e2e.ts` "a click on a task opens it for editing", `e2e/ui/tasks.e2e.ts` "Delete asks a second time".
- A failure rolls the task back and says why. Auto: `e2e/ui/tasks.e2e.ts` "without a network a tick goes back and the reason is shown".
- Offline shows the saved lists. Auto: `src/model/tasks-offline.test.ts`.
- An account without permission shows "Give access". Auto: `e2e/ui/tasks.e2e.ts` "an account that has not allowed tasks".
- A list's checkbox hides its tasks, remembered. Auto: `e2e/ui/tasks.e2e.ts` "the switch of a list hides its tasks in the calendar and is remembered".
- Tasks in Week, Day, Month and Schedule. Auto: `e2e/ui/tasks.e2e.ts` "Week: a task stands in the all-day row", `e2e/ui/tasks.e2e.ts` "Month and Schedule show the tasks of each day".
- Tick and click on a task in the calendar. Auto: `e2e/ui/tasks.e2e.ts` "a tick in the calendar completes the task there and in the panel".
- Drag a task onto a day. Auto: `src/model/task-drag.test.ts`, `e2e/app/tasks.app.mjs` "a task dragged from the panel onto a day gets that day".
- The log has no task titles. Auto: `e2e/app/tasks.app.mjs` "the log has no task titles".
- Tasks against the real Tasks API: create, tick, move, delete, changes read back. Gap: live checks.

### Travel time
- Hatched strip before the event and a line in the card. Auto: `e2e/ui/features.e2e.ts` "a hatched strip before the event and a line in the card".
- Travel counts as busy in free time and overlaps. Auto: `src/model/travel-guests.test.ts` "travel is busy: in free time and in overlaps between accounts".
- Stored in the event's hidden fields. Auto: `src/model/travel-guests.test.ts` "saved to a hidden field".

### Free time
- Gaps of the days on screen from now, Copy. Auto: `e2e/ui/features.e2e.ts` "the gaps of the week from now on, weekends on and off, Copy".
- Weekend follows the region. Auto: `src/shared/lib/free.test.ts` "Saturday and Sunday in Britain, Friday and Saturday in Saudi Arabia".
- Nothing free: says why, no Copy. Auto: `e2e/ui/features.e2e.ts` "nothing free: says why, no Copy, a way to the next days".
- Opens from the clock button and Ctrl+K. Auto: `src/ui/FreeSlots.test.tsx` "the clock button opens it".

### Holidays and week numbers
- Holiday countries named in the app's language. Auto: `src/shared/lib/own-words.test.ts` "the countries of the holidays are named as in CLDR".
- Holidays of a country are shown, read-only. Auto: `e2e/ui/views.e2e.ts` "holidays: a country".
- ISO week numbers in the title, the mini month and Month. Auto: `e2e/ui/views.e2e.ts` "week numbers in the title, the mini month and Month".

### Calendar subscriptions (.ics)
- Add by link (webcal too), a web page is refused. Auto: `e2e/ui/feeds.e2e.ts` "a subscription by link", `src-tauri/src/feeds.rs` "webcal_becomes_https", `src/shared/api/feeds.test.ts` "a calendar file is recognized in any letter case, a web page is not".
- Search finds events of the subscription. Auto: `e2e/ui/feeds.e2e.ts` "search finds events of the subscription".
- Subscriptions in the widget and the tray agenda. Gap: no test yet.
- Download limits. Auto: `src-tauri/src/feeds.rs` "refuses_a_file_announced_as_too_large", `src-tauri/src/feeds.rs` "only_web_links_pass".
- Offline copy of a subscription. Auto: `e2e/ui/feeds.e2e.ts` "without a network the subscription shows the last downloaded copy".
- Recurrence and zones in .ics files. Auto: `src/shared/lib/ics.test.ts`, `src/shared/lib/ics-edges.test.ts`, `src/shared/lib/tz-feeds.test.ts`.

### Quick add
- Ctrl+Enter opens the form, N focuses the field. Auto: `e2e/ui/quick-add.e2e.ts` "Ctrl+Enter opens the full form filled in", `e2e/ui/quick-add.e2e.ts` "N focuses the field".
- Dates in words, weekdays, "in 3 days". Auto: `src/shared/lib/quick-en.test.ts`, `src/shared/lib/quick-core.test.ts`.
- Time forms and ranges. Auto: `src/shared/lib/quick-draft.test.ts`, `src/shared/lib/quick-core-edges.test.ts`.
- Length, one hour by default, all-day without a time. Auto: `src/shared/lib/quick-units.test.ts`.
- `#calendar` and `@place`. Auto: `src/shared/lib/quick-draft.test.ts` "a timed event with its own calendar and place".
- Each language. Auto: `src/shared/lib/quick-slavic.test.ts`, `src/shared/lib/quick-uk.test.ts`, `src/shared/lib/quick-be.test.ts`, `src/shared/lib/quick-es.test.ts`, `src/shared/lib/quick-fr.test.ts`, `src/shared/lib/quick-pt.test.ts`, `src/shared/lib/quick-de.test.ts`, `src/shared/lib/quick-ja.test.ts`, `src/shared/lib/quick-zh.test.ts`, `src/shared/lib/quick-hi.test.ts`, `src/shared/lib/quick-ar.test.ts`, `src/shared/lib/quick-bn.test.ts`.
- A Russian phrase in the English interface. Auto: `src/shared/lib/quick-detect.test.ts`, `e2e/ui/quick-add.e2e.ts` "a Russian phrase in the English interface".
- The shortcut window labels the examples and keeps its hint inside the window. Auto: `src/quick/QuickWindow.test.tsx` "the quick add window labels the examples of the preview only", `e2e/ui/demo.e2e.ts` "quick add keeps its hint inside the window under the label".
- Quick add in the widget and the shortcut window. Auto: `e2e/ui/hotkey.e2e.ts` "the quick add window: type, Enter, the field is empty again", `e2e/app/main.app.mjs` "quick add creates an event for tomorrow".

### Search
- Ctrl+F or /, a click opens the event on its day. Auto: `e2e/ui/views.e2e.ts` "search: Ctrl+F, results, a click opens the event on its day".
- Upcoming first, then the past newest first. Auto: `src/shared/api/calendar-read.test.ts` "upcoming results first, nearest first; then past ones, newest first".
- One meeting in several accounts found once. Auto: `src/model/search.test.ts` "keeps the copies of one meeting together within the 40 results".
- A late answer for an older text is not shown. Auto: `src/model/search.test.ts` "a late answer for the previous text is not shown either".

### Video calls
- Join from 15 minutes before the start until the end. Auto: `src/shared/lib/meeting.test.ts` "from 15 minutes before the start until the end", `e2e/ui/events.e2e.ts` "a call has Join with the provider".
- Meet opens in the event's account. Auto: `src/shared/api/calendar.test.ts` "a Google Meet call opens in the account the event comes from".
- Add a Google Meet call. Auto: `e2e/ui/meet.e2e.ts` "a new event with Google Meet gets Join in the card", `e2e/ui/meet.e2e.ts` "Meet can be added to an event without a call".
- Links of Meet, Zoom, Teams in the location or description. Auto: `src/shared/lib/meeting.test.ts`, `src/shared/lib/meeting-edges.test.ts`.

### Reminders and the hard-to-miss alert
- Notifications from own or the calendar's reminders. Auto: `src/model/reminders-app.test.ts` "an event without its own reminders uses the calendar".
- A click on the notification opens the event's day. Auto: `src-tauri/src/toast.rs` "only_a_click_on_the_notification_itself_opens_the_app".
- A meeting in two accounts reminds once. Auto: `src/model/reminders-app.test.ts` "a meeting two accounts were invited to goes to Rust once".
- Schedule after sleep, late reminders skipped. Auto: `src-tauri/src/reminders.rs` "scheduler_sleeps_until_the_next_reminder_but_at_most_a_minute", `src-tauri/src/reminders.rs` "reminder_late_after_sleep_is_skipped_for_good".
- Own sound file: WAV or MP3, 5 MB. Auto: `src-tauri/src/sound.rs` "the_first_bytes_must_be_those_of_a_sound", `src-tauri/src/sound.rs` "the_limit_for_the_users_file_is_five_megabytes".
- Built-in sounds are short mono WAVs. Auto: `src-tauri/src/sound.rs` "built_in_sounds_are_short_mono_wav_files_that_end_in_silence".
- Do not disturb: silent. Auto: `src-tauri/src/sound.rs` "notifications_play_nothing_while_windows_keeps_them_quiet".
- "Remind even in Do not disturb". Auto: `src-tauri/src/reminders.rs` "an_event_marked_to_remind_while_windows_is_quiet_opens_the_window_instead".
- "Hide titles in notifications". Auto: `src-tauri/src/reminders.rs` "private_mode_hides_the_event_title".
- Alert: Join, Snooze, Dismiss, Enter and Esc. Auto: `src/alert/AlertWindow.test.tsx` "Enter joins the first call", `e2e/app/alert.app.mjs` "the alert shows the meeting with Join, Snooze and Dismiss", `e2e/app/alert.app.mjs` "Dismiss closes the alert".
- A snoozed alert comes back once. Auto: `src-tauri/src/reminders.rs` "snoozed_reminder_comes_back_once_whatever_the_setting".
- Notifications off keeps only alerts. Auto: `src-tauri/src/reminders.rs` "turning_notifications_off_keeps_only_prominent_reminders".
- Signing out of the last account stops the reminders, snoozed and open ones too, and closes their window; examples never remind. An expired sign-in or a missing client keeps them, and a new sign-in sends them again. Auto: `src-tauri/src/reminders.rs` "the_preview_discards_even_open_snoozed_and_late_reminders_with_and_without_a_client", `src-tauri/src/reminders.rs` "the_preview_closes_the_window_of_the_reminders_and_an_expired_sign_in_does_not", `src-tauri/src/reminders.rs` "the_preview_shows_no_reminder_that_is_due", `src-tauri/src/reminders.rs` "a_sign_out_waits_for_the_reminders_being_shown_and_takes_them_off", `src-tauri/src/reminders.rs` "an_expired_sign_in_or_a_missing_client_keeps_the_reminders", `src/model/reminders-app.test.ts` "a new sign-in after an expired one sends the reminders again without a restart of the window", `src/model/reminders.test.ts` "keeps examples out of reminders, alerts and the tray schedule".
- A notification is really shown, with its title, silent when asked. Claude: the toast history of the build from PowerShell (acceptance tooling).
- The reminder sound plays. Claude: the app's own peak meter (per audio session). User: how it sounds.
- The alert window shows above a full-screen app. Claude: screenshot with a full-screen window in front.
- An own sound file picked through the Windows dialog. Claude: the file name goes into the dialog with WM_SETTEXT.

### Desktop widget
- Clock, month, next events and quick add. Auto: `e2e/ui/app.e2e.ts` "clock, month, the next events and quick add", `e2e/app/main.app.mjs` "the widget window shows the clock, the month and the next events".
- Countdown. Auto: `src/widget/countdown.test.ts`.
- Tasks under events, three at most. Auto: `src/widget/tasks.test.ts`.
- Month arrows, the title brings today back. Auto: `src/widget/Widget.test.tsx` "arrows page the months and load each; the title brings the current month back".
- Compact view and Join under the countdown. Auto: `e2e/ui/views.e2e.ts` "the widget puts Join under the countdown, in the full and the compact view".
- Place remembered. Auto: `src/widget/placement.test.ts`.
- The widget labels the examples, the label leads to the sign-in, and the example tasks show without a Google client too. Auto: `src/widget/Widget.test.tsx` "is labeled, and the label opens the sign-in panel of the main window", `src/widget/tasks-flow.test.ts` "the example tasks are asked for, shown and ticked without a Google client too".
- The widget, the tray agenda and quick add show only the answer to their latest calendar list and events. Auto: `src/widget/model-flow.test.ts` "of an older refresh does not replace the newer list, its events or its cache time", `src/widget/model-flow.test.ts` "failing after a newer one loaded shows no error".
- A sign-out in the widget windows: answers that come after it are dropped, the load error and the loading go, a signed-out account's events, calendars and age of saved data go at once. Auto: `src/widget/model-flow.test.ts` "keeps the events and month dots that arrive after it empty", `src/widget/model-flow.test.ts` "clears the load error, so an account signed in next does not see it", `src/widget/model-flow.test.ts` "hides that account's events at once, before the next load", `src/widget/model-flow.test.ts` "drops that account's calendars at once, so quick add does not offer them", `src/widget/model-flow.test.ts` "keeps the events of a subscription that arrive after it empty", `src/widget/model-sync.test.ts` "read once every account signs out", `src/widget/model-sync.test.ts` "read of an account that signs out".
- Only the widget when Windows starts. Auto: `src-tauri/src/windowing.rs` "sign_in_launch_starts_without_the_main_window".
- The widget on another monitor and at another scale keeps its place and look. Claude: screenshots.

### Tray
- Left click: agenda of today and tomorrow. Auto: `e2e/app/agenda.app.mjs` "the agenda lists today and tomorrow with Open calendar", `src/agenda/agenda.test.ts`.
- The agenda labels the examples, on the line of the days. Auto: `src/agenda/AgendaWindow.test.tsx` "the tray agenda labels the examples of the preview only", `e2e/ui/demo.e2e.ts` "the label of the tray agenda stands on the line of the days".
- Agenda in the bottom right corner. Auto: `src-tauri/src/windowing.rs` "agenda_sits_in_the_bottom_right_corner_of_the_work_area", `src-tauri/src/windowing.rs` "click_that_hid_the_agenda_does_not_reopen_it".
- Right-click menu entries. Claude: the menu opened through the tray window, screenshot.
- Closing the main window hides it to the tray. Claude: close the window, the process and the tray icon stay.
- Tray icon colors. Auto: `src-tauri/src/tray_mark.rs`, `src/shared/lib/appearance-tray.test.ts`.

### Look and feel
- Theme system, light, dark. Auto: `e2e/ui/app.e2e.ts` "theme: Dark and Light are applied and remembered".
- Styles and fonts applied at once. Auto: `e2e/ui/app.e2e.ts` "style and fonts: applied at once, remembered".
- Calm palettes. Auto: `e2e/ui/calm-style.e2e.ts` "starts on Calm in yellow, a palette is picked and kept".
- A new install starts on Calm, an update keeps the old style. Auto: `e2e/ui/calm-style.e2e.ts` "a new install", `src-tauri/src/config.rs` "a_new_install_starts_solid_as_calm_and_an_update_keeps_the_glass_until_a_style_is_sent".
- Windows contrast themes. Auto: `e2e/ui/contrast.e2e.ts`, `e2e/ui/panels.e2e.ts` "in forced colors the glass keys keep an edge".
- Glass on and off. Auto: `src/ui/Settings.test.tsx` "glass: turned on and off", `src-tauri/src/config.rs` "the_main_window_has_glass_only_when_it_is_on_and_the_style_is_not_solid".
- Right to left for Arabic. Auto: `e2e/ui/app.e2e.ts` "Arabic, right to left".
- Nothing moves at rest. Auto: `e2e/ui/idle.e2e.ts`.
- Reduce motion. Auto: `src/ui/TimeGrid.test.tsx` "with reduce motion the event steps from slot to slot".
- App icon in installers, window and taskbar. Claude: screenshots of the installer, the window and the taskbar.

### Languages and regions
- The language switches at once. Auto: `e2e/ui/app.e2e.ts` "language: German changes the interface at once".
- Long titles cut at their own end. Auto: `e2e/ui/titles-rtl.e2e.ts`.
- Region sets the first day, 12 or 24 hours. Auto: `e2e/ui/format.e2e.ts` "Sunday first and 12 hours", `e2e/ui/format.e2e.ts` "Saturday first and 12 hours".
- Belarusian dates from the app's own words. Auto: `e2e/ui/belarusian-dates.e2e.ts`, `src/shared/lib/own-words.test.ts`.

### Offline
- Saved answers and "Offline. Showing data from…". Auto: `src/shared/api/cache-edges.test.ts` "over the limit the oldest responses go first", `src/app/App.test.tsx` "says the calendar is offline when no error covers it".
- Without a network a sign-out takes that account's time off "Offline. Showing data from…", and a sign-out of every account the banner, also when a read begun before the sign-out ends after it. Auto: `src/widget/model-sync.test.ts` "without network a sign-out takes the age of that account's saved data off the warning", `src/shared/api/bridge.test.ts` "a sign-out without network takes only that account's saved data off the offline notice", `src/shared/api/cache-edges.test.ts` "keeps the oldest time of every account until a sign-out takes that account's away", `src/shared/api/cache-edges.test.ts` "takes no time of a copy saved before the cache was cleared". A copy saved after the clock was put back past the sign-out still counts: `src/shared/api/cache-edges.test.ts` "takes the time of a copy saved after the clock was put back past a sign-out", `src/shared/api/cache-edges.test.ts` "keeps the answers of every read begun after the clock was put back past a sign-out, whichever answers first", `src/shared/api/cache-edges.test.ts` "saves an answer after the clock was put back even when storage refuses to forget".
- The banner says "Offline" only while no read answers live, and keeps the time of saved calendars an account Google is busy for still shows. Auto: `src/model/small-models.test.ts` "says only how old the data is when saved data is shown with the network working", `src/widget/model-sync.test.ts` "keeps the warning while a temporarily failed account shows calendars from the saved copy".
- The age of offline data counts only what is shown: a read whose later page failed, or tasks not all read, are left out. Auto: `src/shared/api/cache.test.ts` "leaves out the saved pages of a read that failed on a later page", `src/shared/api/calendar-read.test.ts` "the age of saved events leaves out a calendar whose later page failed", `src/model/tasks-offline.test.ts` "gives no age of saved tasks it could not show".
- An older answer does not replace a newer saved copy, and a read sent before a sign-out saves nothing. Auto: `src/shared/api/cache-windows.test.ts` "an older read in the widget cannot replace a fresher page from the main window", `src/shared/api/cache-windows.test.ts` "a read the widget sent before the main window cleared the cache saves nothing when it answers".
- The reads for reminders save nothing, so they do not push saved weeks out. Auto: `src/model/reminders-cache.test.ts` "reads the events for reminders without pushing the saved answers out".
- Proxy from the Windows settings. Auto: `src-tauri/src/proxy.rs`, `src-tauri/tests/system_proxy.rs`.
- Windows certificate roots. Auto: `src-tauri/tests/windows_roots.rs`.
- Every HTTP client is on the checked list. Auto: `src-tauri/src/lib.rs` "every_http_client_the_app_builds_is_on_the_list_the_proxy_and_certificate_tests_check".
- A company proxy that inspects TLS with its own root certificate. Gap: no environment yet.

### Settings
- Own window, Esc closes it. Auto: `e2e/app/settings.app.mjs` "the gear opens Settings in a separate window", `e2e/app/settings.app.mjs` "Esc closes the Settings window", `src-tauri/src/windowing.rs` "settings_open_centered_on_the_main_window".
- Changes reach the other windows without a reload. Auto: `e2e/app/settings.app.mjs` "another language and time format reach the main window and the widget without a reload".
- Launch with Windows. Auto: `e2e/app/ux.app.mjs` "launch with Windows writes and removes the Run entry", `src/ui/Settings.test.tsx` "launch with Windows shows what really happened".
- Version and "What's new". Auto: `src/ui/Settings.test.tsx` "the version and What".
- A low window scrolls the section. Auto: `e2e/ui/settings-sections.e2e.ts` "a low window: the open section scrolls".

### Keyboard shortcuts
- View keys D, W, M, A. Auto: `e2e/ui/views.e2e.ts` "view switch: buttons and keys D, W, M, A".
- Ctrl+K command menu. Auto: `e2e/ui/commands.e2e.ts` "go to a date written in words", `e2e/app/keys.app.mjs` "Ctrl+K opens the command menu, Esc closes it".
- ? shows the list. Auto: `e2e/ui/shortcuts.e2e.ts` "? opens the list of shortcuts, Esc closes it", `e2e/app/keys.app.mjs` "? opens the list of shortcuts".
- Events without the mouse. Auto: `e2e/ui/keyboard.e2e.ts`, `src/app/useEventKeys.test.tsx`.
- Global quick add shortcut. Auto: `e2e/app/quick.app.mjs` "a shortcut from the list is registered".
- A busy shortcut falls back to another. Auto: `src-tauri/src/config.rs` "hotkey_candidates_start_with_the_chosen_one".
- F10 and Alt alone do nothing. Auto: `src-tauri/src/system_menu.rs` "f10_or_alt_alone_does_not_open_the_system_menu".
- Event commands in Ctrl+K. Auto: `e2e/ui/command-event.e2e.ts` "move to tomorrow", `e2e/ui/command-event.e2e.ts` "an hour later".
- The global quick add shortcut works while another app is in front. Claude: WM_HOTKEY to the app's hotkey window.

### Errors and the log
- Load problems name the failed calendars. Auto: `e2e/ui/sync.e2e.ts` "Google answers 503: an error with Retry".
- A window crash offers Restart. Auto: `e2e/ui/app.e2e.ts` "the main window offers to restart instead of a blank page".
- The log has no personal data. Auto: `e2e/app/main.app.mjs` "the log has the app start and no personal data", `src-tauri/src/logging.rs` "masks_emails".
- Google status and reason in the log. Auto: `src-tauri/src/logging.rs` "release_logs_tell_google_failures_apart_by_status_and_reason".

### Privacy and permissions
- Two required permissions only. Auto: `src-tauri/src/oauth.rs` "sign_in_needs_both_calendar_permissions_and_nothing_else".
- Only Calendar, Tasks and Drive paths go to Google. Auto: `src-tauri/src/google.rs` "rejects_foreign_paths", `src-tauri/src/google.rs` "allows_tasks_drive_files_and_free_busy".
- Window permissions and content policy. Auto: `scripts/desktop-permissions.test.mjs` "enables only the reviewed local capabilities".
- Calendar data never in statistics. Auto: `src-tauri/src/telemetry/catalog.rs` "props_that_are_not_on_the_list_are_dropped".
- Live checks act only as test account A, write only to its test calendars, change only what their own run created and send no email. Auto: `e2e/live/fence.test.ts` "refuses any other account, reads included", `e2e/live/fence.test.ts` "leaves events of earlier runs and of anyone else alone", `e2e/live/fence.test.ts` "sends no email to guests, whatever the app asked", `e2e/live/fence.test.ts` "refuses a move the URL parser finds only after the fence looked", `e2e/live/fence.test.ts` "refuses a write past an event's own path", `e2e/live/fence.test.ts` "refuses a path that the URL parser takes for another host". The fence parses the path as a URL: a write goes only to a calendar's events, one event or its move to one test calendar.
- Only the live checks get the test account's token, only on main, never for pull requests. Auto: `scripts/workflows.test.mjs` "gives the test account's Google token only to the live checks".
- The secret script stops at the first failed `gh` call, takes the newest sign-in of account A outside the acceptance build, refuses the acceptance build in any letter case, and stores no token Google no longer accepts with the release client. Auto: `scripts/live-google-secret.test.mjs` "stores no token Google no longer accepts", `scripts/live-google-secret.test.mjs` "stops before any gh call when Google refuses the client", `scripts/live-google-secret.test.mjs` "never checks the sign-in with a client from the build's settings", `scripts/live-google-secret.test.mjs` "asks for the release client when none is set", `scripts/live-google-secret.test.mjs` "refuses the acceptance build named as the source of the token", `scripts/live-google-secret.test.mjs` "stops at the first failed gh call", `scripts/live-google-secret.test.mjs` "takes the newest sign-in of the account outside the acceptance build when no build is named, and says which", `scripts/live-google-secret.test.mjs` "passes over a newer sign-in of the acceptance build stored in capitals", `scripts/live-google-secret.test.mjs` "asks for a build of its own when only the acceptance build has a sign-in of the account".
- Live checks in CI answer and fail the way the app's own request does, and take only the methods the app takes. Auto: `e2e/live/direct.test.ts` "fails as the app's own request does", `e2e/live/direct.test.ts` "takes Google's reason from", `e2e/live/direct.test.ts` "never sends the token to", `e2e/live/direct.test.ts` "refuses the method", `e2e/live/direct.test.ts` "sends a method in any letter case as the app does".

### Usage statistics
- On by default, off drops the queue. Auto: `src-tauri/src/config.rs` "usage_statistics_are_on_until_turned_off", `e2e/ui/usage-stats.e2e.ts`.
- Notices. Auto: `e2e/ui/stats-notice.e2e.ts`.
- The server knows every event the app sends. Auto: `src-tauri/src/telemetry/catalog.rs` "the_server_knows_every_event_and_value_the_app_sends".
- How a pending delete met a changed series is counted, with nothing of the event. Auto: `src/model/track-events.test.ts` "counts each pending deletion a split from an earlier day drops, with nothing from the deletion", `src/model/track-events.test.ts` "does not count a series this app split itself from a later day", `src-tauri/src/telemetry/catalog.rs` "a_pending_deletion_tells_only_how_a_changed_series_met_it", `src/model/track-events.test.ts` "counts a change met by a deletion chosen after this app's own split of a later day".
- The statistics tell the preview from activity on accounts: closing the card and the first action in the examples, nothing as events or tasks; the dashboard shows how many of the period signed in later. Auto: `src/shared/telemetry/track.test.ts` "distinguishes preview use from account activity and sends no event details", `analytics/test/queries.test.ts` "counts the demo tried in the chosen period only, from its first day to today", `analytics/test/queries.test.ts` "splits installs that tried the demo after dismissing the card by their first subsequent sign-in".
- Damaged settings never turn statistics on. Auto: `src-tauri/src/config.rs` "a_damaged_settings_file_never_turns_statistics_on".
- A test build sends no statistics. Claude: built without the statistics key, no request to the statistics host.
- The statistics server gets the release's batches. User: the dashboard after the release.

### Installation and updates
- Installers. Auto: `src-tauri/tests/installers.rs`.
- Update check timing. Auto: `src-tauri/src/updater.rs` "the_first_check_waits_a_minute_after_the_start", `src-tauri/src/updater.rs` "a_failed_check_is_tried_again_in_an_hour_not_a_day".
- The Store build asks only the Store. Auto: `src-tauri/src/updater.rs` "the_app_installed_from_the_store_asks_only_the_store".
- Update card. Auto: `e2e/ui/update.e2e.ts` "the card sits in the corner without taking the focus".
- A failed install says so. Auto: `src/model/update.test.ts` "a failed install says so and can be tried again".
- "Update" next to the time of the last sync: stays after Later, asks first, installs as the card does, in the Store build too. Auto: `src/ui/UpdateButton.test.tsx` "asks first: the app will close, update and open again", `src/ui/UpdateButton.test.tsx` "stays after Later on the corner card, until the app is updated", `src/ui/UpdateButton.test.tsx` "is there in the Store build too, and installs through it", `e2e/ui/update.e2e.ts` "Update next to the last sync stays after Later and asks before it updates".
- "Update" shows in the side panel before the first sign-in too. Auto: `src/ui/Sidebar.test.tsx` "shows Update once a newer version is found, in the calendars and in the tasks".
- An install started from the side panel takes the corner from the statistics card, so its failure is seen, and gives it back on Later. Auto: `src/ui/StatsNotice.test.tsx` "gives the corner to the update installed from the side panel, so a failed install is seen, and takes it back on Later".
- The Store build installs its update through the Store; installed or cancelled is no failure, any other end or 10 minutes without one opens the Store page. Auto: `src-tauri/src/updater.rs` "each_source_is_asked_its_own_way_and_the_store_installs_its_own_update", `src-tauri/src/updater.rs` "the_store_update_installed_or_cancelled_in_its_dialogs_opens_no_page_and_is_no_failure", `src-tauri/src/updater.rs` "a_store_install_that_never_ends_fails_so_its_page_opens_instead", `src-tauri/src/store.rs` "an_operation_given_up_on_while_it_runs_is_cancelled_once_and_a_finished_one_is_not", `src-tauri/src/store.rs` "the_store_install_read_from_the_source_is_waited_for_only_through_its_cancel". User: "Update from the app" in `docs/msix.md`, once a version after the one that brought it is live in the Store.
- Windows session end quits the app, the exit work done in order. Auto: `src-tauri/src/session_end.rs` "an_ending_session_or_a_request_to_close_ends_the_app_without_reaching_the_window", `src-tauri/src/session_end.rs` "the_event_target_is_found_by_the_class_name_of_the_tao_the_app_is_built_with", `src-tauri/src/exit.rs` "a_session_ending_on_return_does_the_exit_work_saves_the_windows_and_then_quits", `src-tauri/src/session_end.rs` "a_cancelled_session_end_and_other_messages_reach_the_window_and_leave_the_app_running".
- The running build quits cleanly when Windows really ends the session or an installer closes it: the process ends without a crash report, statistics waiting to be sent and window places are saved. Claude: WM_QUERYENDSESSION and WM_ENDSESSION from PowerShell to the app's event window, and an installer run over the running build (Restart Manager closes it).
- Opens again after a package update, with its window or in the tray as it was. Auto: `src-tauri/src/lib.rs` "the_packaged_app_opens_again_after_windows_closed_it_for_an_update", `src-tauri/src/restart.rs` "the_app_opens_again_only_after_windows_closed_it_for_an_update_with_its_window_or_in_the_tray", `src-tauri/src/windowing.rs` "a_restart_after_an_update_of_the_package_keeps_the_launch_of_the_old_app_and_its_main_window_as_it_was", `src-tauri/src/restart.rs` "the_first_registration_is_as_the_main_window_is_now_and_as_the_app_started".
- Autostart: StartupTask or Run key. Auto: `src-tauri/src/autostart.rs`.
- Store rating card after two weeks. Auto: `e2e/ui/rating.e2e.ts` "Store build, in use for two weeks".
- The release runs the Rust tests of the tagged commit before it builds. Auto: `scripts/workflows.test.mjs` "runs the Rust tests of the tagged commit before it builds the installers", `scripts/workflows.test.mjs` "builds the Rust tests without debug info, as CI does".
- Versions equal in all files. Auto: `src/shared/lib/version.test.ts`.
- The installers install over the previous version. Claude: on a temporary GitHub Actions Windows machine, never on this computer.
- The GitHub updater finds, downloads and installs an update. Claude: a local update server (acceptance tooling).
- The app opens again after Windows closes it for a package update. Claude: a dev-registered MSIX updated by hand.
- The release .msix installs and starts as a package, with launch with Windows as a StartupTask. Claude: the package registered under its own development identity (`scripts/build-msix.ps1` with `-Register`), apart from the user's Store app.
- Install and update from Microsoft Store, the rating dialog, the update from the app. User: the Store-signed package exists only through the Store, and on this computer it is the user's own app with their settings and sign-in, so Claude does not install it. Steps: "Rating dialog" and "Update from the app" in `docs/msix.md`; the update from the app is checked after the next version is live in the Store, with the version before it installed.
- Launch with Windows after a real sign-in to Windows. User: restarts Windows and signs in.

## Added by release

- Unreleased: the preview with examples before the first sign-in and the expired sign-in that is not a preview (Google accounts and sign-in, with lines in Recurring events, Tasks, Quick add, Reminders, Desktop widget, Tray, Usage statistics, and Installation and updates).
- 0.20.3: this plan; live Google checks of recurring series (`e2e/live/series.live.ts`) and their safety fence; the live-google workflow and the script for its secret. Lines for the changes of the release: "Update" next to the time of the last sync, the Store update from the app and the corner it takes, opening again after a package update, the order of the exit work (Installation and updates); the Rust tests in the release workflow; the 403 rate limit, retries of loads that failed in part or for good (Views); failed deletes retired by a confirmed change, the rate limit keeping a delete, moves of one event in order (Events); pending deletes meeting a split or a series cut elsewhere, a count kept by "this and following", only edited fields sent and the days changed one by one carried to the new series, at their place or on their date and with cleared fields, a delete waiting for a split, retries of a carried day, emails to guests outside Google, a save again after an unconfirmed trim, all-day series ended by a count and counted rules the app cannot follow against Google (Recurring events); the guests' notes and extra guests, their answers given while the form was open and the guests added or removed elsewhere meanwhile, emails to removed guests and to guests added elsewhere when the form lists none, a copy of a cut meeting named once (Guests and shared meetings); the latest calendar list and the sign-out in the widget windows (Desktop widget); the age of offline data, older answers and reads for reminders (Offline); how a pending delete met a changed series (Usage statistics); the secret script (Privacy and permissions).
