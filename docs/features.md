# Calm Calendar features

Everything the app can do today, by area. Keep this file up to date with every feature: it is the reference for the README, the Store listing, the website and the release notes. Code paths point to where each feature lives.

Last updated: 2026-12-02 (0.17.0: the reminder field and sound, sign-in steps, failed operations and crashes in the usage statistics).

## Contents

- [Google accounts and sign-in](#google-accounts-and-sign-in)
- [Views](#views)
- [Events](#events)
- [Recurring events](#recurring-events)
- [Time zones](#time-zones)
- [Guests and shared meetings](#guests-and-shared-meetings)
- [Tasks](#tasks)
- [Travel time](#travel-time)
- [Free time](#free-time)
- [Holidays and week numbers](#holidays-and-week-numbers)
- [Calendar subscriptions (.ics)](#calendar-subscriptions-ics)
- [Quick add](#quick-add)
- [Search](#search)
- [Video calls](#video-calls)
- [Reminders and the hard-to-miss alert](#reminders-and-the-hard-to-miss-alert)
- [Desktop widget](#desktop-widget)
- [Tray](#tray)
- [Look and feel](#look-and-feel)
- [Languages and regions](#languages-and-regions)
- [Offline](#offline)
- [Settings](#settings)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Errors and the log](#errors-and-the-log)
- [Privacy and permissions](#privacy-and-permissions)
- [Usage statistics](#usage-statistics)
- [Installation and updates](#installation-and-updates)
- [Not there yet](#not-there-yet)
- [Tests](#tests)

## Google accounts and sign-in

- Sign-in happens in the system browser with OAuth and PKCE; the app never sees the Google password (`src-tauri/src/oauth.rs`).
- While the app waits for the browser (up to five minutes), the sign-in screen and "Add account" offer "Open the sign-in page again" (the same Google page, for a lost or closed tab) and "Cancel" (stops waiting; not shown as an error) (`src/ui/SignInActions.tsx`). A new sign-in started while one waits stops the waiting one the same way, and both buttons then act on the new one (`begin_pending` in `src-tauri/src/oauth.rs`).
- Several Google accounts in one window: "Add account" at the bottom of the sidebar. Calendars are grouped by account, each group has "Sign out".
- "Sign out" shows when the mouse or the focus is on its account (Tab reaches it), so a rare action does not catch the eye all the time. It asks a second time ("Sign out?" in red, shown while asking); it goes back after 5 seconds, on Esc or when focus leaves. Signing out revokes the token at Google.
- If Google stops accepting an account's sign-in, its group says so with "Sign in again"; the other accounts keep working.
- Overlaps between accounts: a timed event that overlaps an event of another account gets a red edge, a warning sign and a note in its card ("Overlaps with: …"). All-day events, events marked "free" and the same meeting in both accounts don't count. Travel time counts.
- Tokens are kept per account by the Rust side; the sign-in of version 0.4 is moved over on the first start.
- Optional Google permissions. The Google consent screen shows each permission as its own checkbox. The two calendar ones are required: a sign-in without them is refused. Three more are optional: Google Tasks (`tasks`), files the app uploads to Google Drive (`drive.file`) and availability of guests (`calendar.events.freebusy`). Which ones an account gave is saved with the account (`features` in `accounts.json`). A feature whose permission is missing shows a line about what it is for and "Give access": the same sign-in again, straight to that account, with the new checkbox (`src/ui/GiveAccess.tsx`, `accessRequested` in `src/model/auth.ts`). Accounts signed in before this version have none of the three and keep working as before. The Rust proxy sends no request to an API the account did not allow (`feature_for` in `src-tauri/src/google.rs`).
- After the first sign-in, a card "What else Calm Calendar can do" in the bottom corner (`src/ui/Welcome.tsx`): switches for the desktop widget, starting with Windows and the hard-to-miss alert for calls (they change the same settings as the tray menu and Settings, and the tray check marks follow, `get_desktop`, `set_widget`, `set_autostart`), a line about quick add from any app with the chosen shortcut and one about the tray agenda. While usage statistics are on, a quiet line above the button says that the app sends them and where to turn them off (Settings, Help). It does not take the focus, Esc closes it only when the focus is in it, and it is shown once (`calm.welcome` in localStorage); Ctrl+K → "What Calm Calendar can do" opens it again.

## Views

- **Day** and **Week**: hours grid with a line for the current time, all-day events in a strip at the top. Opens at 7:00, or near the current hour when today is on screen in the evening.
- **Month**: six weeks, up to four events per day and "N more".
- **Schedule**: four weeks from the chosen day as a list by day; days without events are skipped. Each row: time or "all day", title, repeat and overlap marks, location. A link in the location shows short: the call service ("Zoom", "Microsoft Teams") or the site, the full text on hover (`shortPlace` in `src/shared/lib/meeting.ts`). From 15 minutes before a call until its end the row has Join, as in the widget.
- Events that have ended are paler (opacity 0.55) in Day, Week, Month and Schedule, as in the tray agenda.
- Mini month in the sidebar: picks a day, shows the range on screen, has its own month arrows.
- Toolbar: Today, back and forward, the period title (with the week number when week numbers are on), search (with a magnifier; when the calendar panel (the window without the side panel) is 1160 px or narrower it folds into the magnifier and opens on Ctrl+F, `/` or a click), free time, refresh, settings, view switch. The icon buttons keep their size; when space runs short the search folds first, then the title is shortened.
- The side panel button at the start of the toolbar hides and shows the side panel (Create, quick add, the mini month, calendars). In a wide window the choice is remembered (`calm.sidebar` in localStorage); at 960 px and narrower the panel is folded and the button pulls it out over the calendar (on an opaque background, even with glass or Obsidian), where Esc or a click outside folds it back. While the panel is hidden the toolbar has a "+" button for a new event, and `N` brings the panel back with the cursor in quick add (`src/model/sidebar.ts`, `src/ui/Sidebar.tsx`).
- When the calendar panel is 1160 px or narrower (the side panel is not counted: CSS container queries on `main`) the four view tabs become one button with a menu (Day, Week, Month, Schedule with their keys; arrows, Enter and Esc work in it), so the toolbar fits down to the smallest window of 760 px with the period title whole (`src/ui/ViewMenu.tsx`).
- Calendars can be shown or hidden one by one; colors come from Google. The choice is remembered in the app.
- Data refreshes every 5 minutes, when the window comes back to the front, and with the refresh button. The bottom of the sidebar says when the calendar was last loaded from Google ("Updated 10:42"; with the date if it was not today).
- When Google does not answer (no network, Google busy or down: 429 and 5xx), the app tries again by itself after 5 seconds, 15 seconds and a minute, then goes on with the usual refresh. The error or "Offline" banner has a Retry button (`src/model/sync.ts`).

## Events

- Create: the "Create" button, a click on an empty slot (Week, Day: that half hour; Month: 9:00 that day), quick add, or the widget.
- The event card shows the time, the time in the event's own zone if it differs, Join for calls, the calendar (and account when there are several), travel time, location (a click opens it in Google Maps in the browser; a link in the location field opens itself, `src/shared/lib/maps.ts`), guests with their answers, description, overlaps, the repeat rule, and "In Google".
- The card opens next to its event, not in the middle of the window: after the event in reading direction (before it in Arabic), on the other side when there is no room, under or over a wide event; it never leaves the window and the calendar around it is not dimmed. With no room at any side, or when the event is not on screen (opened from search on another week), it opens in the middle as before. "Edit" moves to the form in the middle of the window (`src/shared/lib/beside.ts`, `src/ui/useBeside.ts`).
- Reminder in the form (after the calendar): when to be reminded, up to five times per event, as Google allows. One row per reminder, nearest to the start first (Google returns them in a different order after each save): a list of usual times, × to remove the row, "Add a reminder" for the next one. A timed event offers at the start, 5, 10 and 30 minutes, 1 hour and 1 day before, and "Custom…" with a number and a unit (minutes, hours, days, weeks; four weeks at most). An all-day event offers the day before at 9:00 or 18:00, two days and a week before at 9:00, and "Custom…" with days before and a clock time; Google counts such reminders from the midnight the day starts with and takes nothing later than that midnight, so a time on the day itself can't be chosen. A reminder at midnight of the day itself is shown as it is, with zero days, and does not get in the way of saving the form; changing it moves it to the day before. A time on the day itself set on the Google website never reaches the app: the Calendar API gives such an event `useDefault: false` without any reminders, the same as an event with none, and takes no time later than that midnight, so the app neither shows nor notifies it, and choosing a reminder in the form replaces it. For a saved all-day event with "No reminder" the field says "Reminders on the day itself, set on the Google website, are not shown here". A number in the custom fields can be cleared and typed again: the field keeps what is typed until it is left. A single row also has "As in the calendar" (for a timed event it names the calendar's own reminders) and "No reminder"; a new event starts with "As in the calendar". Saved as the event's `reminders.overrides` in Google, so the website and phones show the same. The list goes to Google only when it was changed, so editing other fields and dragging keep it; "Duplicate" copies it; "this and following" gives it to the new series. Email reminders set in Google are not shown, but a save sends them back and they count towards the five; "As in the calendar" cannot keep them (Google takes either the calendar's reminders or the event's own), so when it is chosen, by hand or by switching "All day", the field says "Email reminders set in Google will be removed"; when they alone fill the five, the list offers only "As in the calendar" and "No reminder". Switching "All day" on or off returns the event's own times to "As in the calendar", because the same minutes mean another time of day there; "No reminder" stays. In Arabic one and two units are a word without a number ("قبل دقيقتين"), and the unit next to the number field stays in the plural (`src/ui/ReminderField.tsx`, `src/shared/lib/reminder-options.ts`).
- The form: title, all day, start and end date and time, repeat, calendar, reminder, location, description (hint "Agenda, links, notes"), "Add Google Meet video call", guests, and "More" with time zone, travel time, color and attachments. "More" is closed for a new event and opens by itself when the event has another zone, travel time, its own color or attachments; the closed line lists what is inside. Save, Cancel and Delete (and the error and the "this event or following" question) stay at the bottom of the form while it scrolls (`src/ui/EventEditor.tsx`).
- Move an event to another calendar of the same account (Google does not move events between accounts).
- Saving an existing event sends Google only the fields changed in the form (start and end always together); with nothing changed no request goes out. So a change made in Google while the form was open stays, unless the same field was changed here too. A move in the grid, its Undo and Ctrl+K changes send only their own fields (`changedFields` and `patchEvent` in `src/shared/api/calendar.ts`).
- The form checks dates and times before saving: a cleared field, a date that does not exist (30 February) and a time skipped by the switch to summer time in the event's zone (02:30 on 29 March in Warsaw) give "Check the date and time". A change in the form while the "this event or following" question is open hides the question. A save still running when the form is closed does not close the next event opened; its error goes to the banner (`src/model/editor.ts`).
- Delete works with one click (a recurring event asks "This event" or "This and following"). The event leaves the screen at once; a line at the bottom says "Deleted: …" with Undo, × and Ctrl+Z. The event is deleted in Google only when the line closes (8 seconds, 4 more after the mouse or focus leaves it), when the next move or delete comes, or when the window closes; so Undo brings it back untouched and guests get no emails. A refresh while the line is shown keeps it hidden; "this and following" hides occurrences by their date in the series rule, as Google deletes them. Undo leaves out events of a calendar hidden in the meantime and reloads the list. Signing out while the line is shown first sends the delete, then signs out. Every delete is kept in a journal on disk (`calm.pendingDeletes`) from the moment it is chosen until Google answers; if the app quits before that (Quit in the tray closes it at once), the delete is sent once the sign-in of its own account works again. No network or an expired sign-in keeps it in the journal for the next try; Google refusing it for good (the event is already gone) removes it. A move saved while a delete is pending does not replace the "Deleted" line; Undo of a move also refreshes the widget and the tray agenda; a failed delete goes to the banner and the event comes back (`src/model/undo.ts`, `src/ui/UndoToast.tsx`).
- Attachments: the card lists the Google Drive files attached to the event, a click opens one in the browser. In the form a Drive file is attached by pasting its link (Docs, Sheets, Slides, Forms or a Drive file; other links are refused), and removed with ×; up to 25. Attachments go to Google only when the list was changed, so editing and dragging keep them, and "this and following" passes them to the new series (`src/shared/lib/attachments.ts`).
- A file from the computer: "Upload from computer" under the attachments opens the Windows file dialog and uploads the chosen file to the Google Drive of the event's account, then attaches it. Needs the optional `drive.file` permission, with which the app reaches only the files it uploaded itself; an account without it is asked with "Give access" when the button is pressed. The dialog is opened by Rust and the path never comes from the interface (`upload_attachment` in `src-tauri/src/lib.rs`, `src-tauri/src/drive.rs`): a resumable upload in two requests, files up to 100 MB; the log gets the size and the extension, never the name. While a file is on its way the form can be edited but not saved.
- An uploaded file belongs to its event: removed from the list, or left in a form that is closed or cancelled without saving, it goes to the Drive trash (not deleted for good). A file that arrives after its form was closed goes there too (`src/model/upload.ts`).
- Guests and uploaded files: a file in Drive is private. Saving an event that has guests and files uploaded in this form asks "Let the guests view the uploaded files?" with "Give access", "Don't share" and "Cancel" (Esc closes the question, not the form). "Give access" saves the event and then gives each guest view access in Drive, without a separate letter from Drive. If sharing fails the event stays saved and the error bar says why. Files attached by a link are never shared by the app.
- Color of a single event: the calendar color or one of Google's 11 event colors (Lavender … Tomato), as on the Google Calendar website. Shown in every view, the card, the widget and the tray agenda; stored in Google (`colorId`), so the website and phones show it too (`src/shared/lib/colors.ts`).
- "Duplicate" in the card opens the form of a new event with the same title, time, time zone, location, description, travel time and guests. An occurrence of a series is copied as one event; the old video call and the guests' answers are not copied. An event from a read-only calendar (holidays, someone else's calendar) is copied into your first calendar.
- Week and Day: drag an event to another time or day, drag its bottom edge to change the length; 30-minute snap on click, 15-minute step when dragging, Esc cancels. The change is saved at once and keeps the event's time zone; the line "Moved: …" appears at the bottom once Google has saved the move, with Undo (also Ctrl+Z); Undo changes only the time and its time zone back, so a color or place changed meanwhile stays. Ctrl+K "Move to tomorrow" and "An hour later" get the same line.
- Read-only calendars (holidays, other people's calendars) open in the card only.

## Recurring events

- Repeat field with presets (every day, weekdays, every week on this day, every month, every year) and a custom rule: interval, weekdays, "2nd Tuesday" or "on the 14th", end never, on a date or after a number of times (`src/ui/RepeatField.tsx`, `src/shared/lib/rrule.ts`).
- Saving or deleting one occurrence asks "This event" or "This and following".
- "This and following" from the first occurrence changes the whole series; from the middle it splits the series: the old one ends before this occurrence, the new one keeps guests, the Meet link, reminders and the app's own fields.
- Weekdays and the end date of a rule are counted in the event's time zone.

## Time zones

- The event form has a time zone field; the times in the form are the clock time in that zone, with "Your time: …" below when it is not the system zone.
- An event keeps its Google time zone when it is edited, dragged or edited as "this and following". A different end zone (a flight) is kept until the zone is changed in the form.
- Second time zone (Settings): an extra hour column in Week and Day with the zone's short name on top; half-hour zones show ":30".
- Zone names and offsets come from the system (`Intl`), no time zone library (`src/shared/lib/tz.ts`).

## Guests and shared meetings

- Guests field in the form: add by email with Enter or a comma, a wrong address is refused, remove with ×. Each guest shows the answer: going, not going, maybe, no reply yet; the organizer is marked.
- Google emails the guests about the new meeting, its changes and its cancellation, as on the Google Calendar website.
- Answer an invitation in its card: "Going? Yes · No · Maybe", shown for someone else's meeting that this account is invited to. Only your own answer goes to Google (`attendeesOmitted`), the organizer gets Google's email; in a series the answer is for that occurrence.
- Only the organizer can change the guest list; for someone else's meeting the field is hidden and the list is left alone.
- Guests' availability, in the form of a timed event of your own (`src/model/find-time.ts`, `src/shared/lib/find-time.ts`, `src/ui/FindTime.tsx`). Needs the optional `calendar.events.freebusy` permission of the event's account: Google tells only the busy stretches of time, never what the events are. Next to each guest: "busy 14:00–15:00", "free" or "no data" for the time in the form. "no data" is a person Google does not tell about (another organization, a hidden calendar): never shown as free. The note follows the time in the form without a new request; Google is asked again when the guests or the day change, 0.4 s after the last change, and a late answer is dropped.
- "Find a time" under the guests lists the nearest times when you and every guest with known time are free: as long as the event, starting on the hour or half hour, in the working hours and with the weekend choice of "Free time" (`calm.freeSlots`), from the day of the event but not before now, for 7 days, at most 3 a day and 6 in all. A click sets the time of the event. Your own busy time comes from each of your accounts that gave the permission. The event being edited does not block its own old time, for you or the guests. Guests with "no data" do not narrow the list and are named under it. An account without the permission is offered "Give access" when the button is pressed. Nothing of this is saved: it lives while the form is open.
- A meeting that two of your accounts are invited to is shown once; its card says "Also in: <other account>". The copy you can edit is the one shown.

## Tasks

Google Tasks of every account that gave the optional `tasks` permission (`src/model/tasks.ts`, `src/shared/api/tasks.ts`, `src/ui/TaskPanel.tsx`).

- Two icons under the mini month switch the side panel between calendars and tasks, as in the macOS calendar; the choice is remembered (`calm.sidebarMode`). "Create", quick add, the mini month and "Add account" stay in both. Ctrl+K → "Tasks" opens the tasks, also when the panel is hidden.
- Tasks are grouped by account, then by task list, in Google's order. A subtask stands indented under its task.
- Subtasks (`nesting` in `src/shared/lib/tasks.ts`): an open task has "Add a subtask", which opens a "New subtask" line right under it; Enter adds one there (Google puts a new subtask first under its task) and keeps the line for the next, Esc or leaving an empty line closes it. "Make a subtask of “…”" puts a task under the open task above it, first among its subtasks; "Take out of “…”" puts a subtask back in the list right after its task. Google keeps one level, so a subtask cannot get subtasks and a task that has some (open or completed) stays on the top level. The move shows at once and goes back with the reason if Google refuses (Tasks API `insert` with `parent`, `move`). Until Google answers the move, that task can be neither ticked nor opened (Google's answer carries the whole task and would undo such a change); a move asked while a change of the task is still on its way, as when the editor saves and moves with one click, goes to Google after the change's answer. Other tasks stay usable.
- A task shows its day at the end of the line ("Today", "Tomorrow" or a short date); a day that has passed is red. Google keeps only the date of a task, never a time: the date is shown as Google stores it, without a time zone.
- "New task" under each list: Enter adds the task first in the list, as Google does.
- The round tick completes a task. It moves to "Completed (N)" under its list, folded by default; a tick there brings it back, the cross deletes that one task, "Clear completed" deletes them all (asks a second time). Completed tasks are read for the last 30 days.
- A click on a task opens it in place: title, notes, day ("No date" takes the day away), "Delete" (asks a second time). Enter, "Save" and moving on to something else save; Esc leaves the task as it was.
- Every change shows at once and then goes to Google; if Google refuses or there is no network, the task goes back and the error bar says why. An answer that arrives after a newer change or after a sign-out is dropped.
- Without a network the last saved lists are shown, as for events.
- An account that has not given the permission shows what it is for and "Give access" instead of its lists.
- The checkbox next to a list's name switches its tasks on and off in the calendar (`calm.taskListVisibility`).
- Tasks with a day in the calendar (`src/ui/TaskChip.tsx`): in the all-day row of Week and Day (the row shows for a task alone), in the day's cell in Month after the events (they share the four lines of a cell, events first), and as the first lines of the day in Schedule with "task" where an event has its time. A task has a round tick and no fill; a completed one stays on its day struck through. The tick completes it, a click on the title opens it for editing in the side panel (the panel comes on screen if it was hidden). Open tasks that are due are also in the desktop widget and the tray agenda (see there); tasks have no reminders.
- Drag a task by its title, from the side panel or from its day (`src/ui/useTaskDrag.ts`, `src/model/task-drag.ts`, `src/shared/lib/task-drop.ts`). The title follows the pointer and the place under it is marked. Dropped on a day (the all-day row of Week and Day, a cell in Month) the task gets that day; while a task is dragged the all-day row is shown even in an empty week. Dropped on a time in Week or Day, an event of one hour is created with the task's title and notes in the main calendar of the task's account (the first calendar it can write to if the main one is read-only), and the task stays and gets the day of the event: Google keeps no time for a task. If the event cannot be created the task is left alone. Esc cancels. Completed tasks are not dragged. The drag uses pointer events, as events do: HTML drag-and-drop does not work in the app's window on Windows.

## Travel time

- "Travel time" in the form: none, 5, 10, 15, 30, 45 minutes, 1, 1.5 or 2 hours.
- Shown as a hatched "On the way" strip before the event in Week and Day, and in the card.
- Counts as busy in Free time and in overlaps between accounts.
- Google Calendar has no such field, so it is stored in the event's private fields in Google: it follows the event to every computer with Calm Calendar, but Google's own apps don't show it.

## Free time

- Clock button in the toolbar: the gaps between events in working hours for the days on screen, from now on, as text for a messenger:
  "When I'm free (Warsaw, GMT+1): Tue, November 10: 11:00–12:00 and 15:00–18:00".
- Working hours, the shortest gap (15 minutes to 2 hours) and weekends on or off; the weekend follows the region (Friday and Saturday in Saudi Arabia).
- All-day events and events marked "free" don't block time; travel time does.
- Copy puts the text on the clipboard. The options are remembered. With nothing free the panel says why ("No free time left in these hours on the days on screen"), Copy is off and "Show the next days" moves the calendar on.

## Holidays and week numbers

- Holidays (Settings): the public holidays of one of 75 countries, from Google's public holiday calendars, with names in the app language when Google has them. The countries are listed in the alphabetical order of the app language. Shown as a separate "Holidays" group in the sidebar, in the widget and in the tray agenda. Kept only in the app: adding a calendar to the Google calendar list would need another Google permission. If the same country's holidays are already in your Google calendars, they are not shown twice.
- Week numbers (Settings): ISO 8601 numbers in the mini month, in the Month view and next to the week title.

## Calendar subscriptions (.ics)

- Settings → Calendar subscriptions: paste the link of an `.ics` calendar (a class schedule, sports fixtures, a calendar published from Outlook); `webcal://` links work too. The app downloads it first: a web page instead of a calendar, a dead link or a link that is already added gets a message. The name comes from the calendar (`X-WR-CALNAME`), otherwise the site's address; colors go round a small palette.
- The calendars are shown in a "Subscriptions" group in the sidebar, in the widget and in the tray agenda, can be hidden like any calendar, are read only (Duplicate copies an event into your own calendar) and are found by search. Kept only in the app: adding a calendar by link to Google would need another Google permission.
- The file is downloaded by Rust (`fetch_feed`, up to 10 MB, http, https and webcal only; the log and error messages get only the site's host, as the path may hold a secret key; a date or time that does not exist, like 30 February, is skipped rather than moved to another day) and parsed in the interface: time zones (IANA, Outlook's Windows names, `/mozilla.org/…` prefixes), all-day events, DURATION, repeats with INTERVAL, COUNT, UNTIL, BYDAY (also "2nd Tuesday", "last Friday"), BYMONTHDAY, BYMONTH, plus EXDATE, RDATE and moved occurrences (RECURRENCE-ID); cancelled events are skipped. A rule with anything else (BYSETPOS…) shows only the first event of the series. Video call links in the location or description get the Join button.
- A downloaded calendar is kept in memory for 10 minutes (Refresh downloads it again); the last copy up to 1.5 MB is saved for offline use and deleted with the subscription (`src-tauri/src/feeds.rs`, `src/shared/lib/ics.ts`, `src/shared/lib/feeds.ts`, `src/shared/api/feeds.ts`).

## Quick add

A field under the "Create" button and in the widget; `N` focuses it. One line, a live preview of how it was understood (its hint says "Enter or click to add"); Enter or a click on the preview creates, Ctrl+Enter (or Ctrl+click) opens the full form filled in. Works in all 13 languages (`src/shared/lib/quick-*.ts`, tests in `quick-*.test.ts`). The phrase is read in the language of its letters: a Russian phrase works with the English interface, an English one with the Russian interface; Russian, Ukrainian and Belarusian are told apart by the letters only one of them has (ў; ї, є, ґ; ы, э, ъ), otherwise the interface language wins; the interface language wins when the phrase uses its script, so Latin letters stay Spanish with the Spanish interface (`src/shared/lib/quick-detect.ts`).

- Date: today, tomorrow, the day after tomorrow, weekday names ("next Wednesday" skips today), "Nov 5", "05.11", "in 3 days", "in 2 weeks"; in Russian also a day of the month alone: "14-го", "14 числа", or ", 14" at the end of the line (this month, or the next one if the day has passed). No date: today, or tomorrow if the time has passed.
- Time: "7pm", "19:00", "at 7", "noon", ranges "7-9pm", "from 2 to 3:30pm", and "fri 18" (a number right after a day is an hour). A time with a colon the clock does not have ("25:30", "9:75") shows "Check the date and time" instead of an all-day event (`src/shared/lib/quick.ts`).
- Length: "50 min", "2h", "1.5 hours", "half an hour"; one hour by default; no time means all day.
- `#work` picks a calendar by the start of its name, `@Gdynia` sets the location (`@Office_Gdynia` for a name with a space).
- Digits of any script (Arabic-Indic, Devanagari, Bengali, full width) are understood.
- The title starts with a capital letter: "tomorrow 7pm dinner with Ola" becomes "Dinner with Ola". Only the first letter changes; a first word with capitals of its own ("iPhone repair") stays as typed (`capitalizeTitle` in `src/shared/lib/quick-core.ts`).

| Language | Example |
|---|---|
| English | `tomorrow 7pm English class 50 min #personal` |
| Russian | `завтра 19:00 английский 50 мин #личное` |
| Spanish | `mañana a las 19:00 clase de inglés 50 min` |
| French | `demain 19h cours d'anglais 50 min` |
| Portuguese | `amanhã 19h aula de inglês 50 min` |
| German | `morgen 19 Uhr Englischkurs 50 min` |
| Japanese | `明日19時 英会話 50分` |
| Chinese | `明天晚上7点 英语课 50分钟` |
| Hindi | `कल शाम 7 बजे इंग्लिश क्लास 50 मिनट` |
| Arabic | `غدًا الساعة 7 مساءً درس إنجليزي 50 دقيقة` |
| Bengali | `কাল সন্ধ্যা 7টায় ইংরেজি ক্লাস 50 মিনিট` |

## Search

- `Ctrl+F` or `/`: searches titles, descriptions and locations in the visible calendars through Google, two years back and forward. Upcoming results first, then past ones from newest; a click opens the event on its day.

## Video calls

- Events with a call get "Join": in the card, in the widget from 15 minutes before the start until the end, in the tray agenda, in the reminder notification and in the hard-to-miss alert.
- "Add Google Meet video call" in the form of a new event or of an event without a call: Google creates the call when the event is saved, and the card gets Join (`conferenceData.createRequest`, within the `calendar.events` permission).
- The link comes from the event's conference (Google Meet, Zoom or Teams add-ons) or from a Meet, Zoom, Teams, Webex, Telemost, Jitsi, Whereby, GoTo, Chime or Skype link in the location or description (`src/shared/lib/meeting.ts`).

## Reminders and the hard-to-miss alert

- Windows notifications for the popup reminders of an event: its own, set in the event form (see [Events](#events)) or in Google, or the calendar's default from Google. All-day events only get reminders set on the event itself (Google does not return the all-day defaults). The text of an all-day reminder names the day of the event ("Today", "Tomorrow", "In 2 days") instead of hours: Google counts its minutes from the midnight the day starts with (`src/model/reminders.ts`).
- The schedule for the next 48 hours is rebuilt every 5 minutes and kept by the Rust side, so reminders come on time even when the window is hidden (`src-tauri/src/reminders.rs`).
- Reminder sound (Settings → Reminders): off, the Windows sound (the default), three sounds built into the app (Chime, Bell, Marimba) or your own file. One choice for both the notifications and the hard-to-miss alert; picking a sound plays it once. "Windows sound" leaves the sound to the notification itself, and the alert, which had no sound before, plays the same Windows notification sound. With a built-in sound or your own file the notification is shown silent (`<audio silent="true"/>`) and the app plays the sound itself, once for everything shown at the same moment; "Off" shows a silent notification and a silent alert. Answering the alert (Join, Snooze, Dismiss, closing the window) stops the sound; so do choosing another sound and closing the settings.
- Your own sound file: "Choose a file…" opens the Windows file dialog (the dialog is opened by Rust, the path never comes from the interface). WAV or MP3 up to 5 MB; the first bytes must be those of such a file, so a renamed document is refused. The file is copied into the app's settings folder as `reminder-sound.wav` or `.mp3`, so the original can be moved or deleted; its name stays in the list as "Your file: …" when another sound is chosen. At most the first 30 seconds play. If the copy is gone, or it turns out not to be a sound when it is played, the Windows sound plays instead. A new file replaces the old one only once its copy is written whole. The log gets the size and the extension, never the name.
- The built-in sounds are synthesized by `scripts/make-sounds.mjs` (no one else's recordings; `src-tauri/sounds/*.wav`, mono, 44.1 kHz) and built into the app. Sounds are played with the Windows media player without the media keys or the "now playing" card; the app keeps one player for all sounds, because Windows leaves a hidden window behind every player it makes (`src-tauri/src/sound.rs`); every notification of a reminder is now built by the app itself (`src-tauri/src/toast.rs`), the notification plugin is the fallback.
- While Windows keeps notifications quiet, a notification plays no reminder sound, the app's own included, and goes silently to the notification center: "Do not disturb" (read from the focus assist state Windows publishes, `NtQueryWnfStateData` found in ntdll at run time, since `SHQueryUserNotificationState` does not see it on Windows 11; the profiles "priority only" and "alarms only" count as on), a focus session of Windows 11 (`FocusSessionManager`), a presentation, a full-screen game. If Windows cannot tell, the sound plays. The hard-to-miss alert keeps its sound, like an alarm. Picking a sound in Settings still plays it. If the app's own notification cannot be shown, the plain one that replaces it has the Windows sound with "Windows sound" and is silent otherwise.
- "Hide titles in notifications": shows "Event" and the time instead, for the lock screen.
- Hard-to-miss alert (off by default; for calls only or for all timed events): a small window over everything a minute before the start, with Join, Snooze 5 min and Dismiss; Enter joins, Esc dismisses. A snoozed alert comes back even after the schedule is refreshed.

## Desktop widget

- Clock, countdown to the next or current event (a long title is shortened, the time left never), a month with dots on busy days, the next five events (holidays included), Join for calls, and a quick add field.
- Tasks under the events: the open tasks due today and the overdue ones (with their day in red), three at most, from the accounts that allowed tasks and the lists shown in the calendar; "N more" opens the task panel of the calendar. The round tick completes a task (it leaves the list at once and comes back if Google refuses), a click on the title opens it for editing in the calendar's side panel. A change of a task in the calendar shows here and the other way round (`src/widget/DueTasks.tsx`, `dueTasks` in `src/widget/tasks.ts`).
- Arrows switch months, a click on the month name goes back to today; a click on a day or an event opens the calendar there.
- Drag it by any spot; its place is remembered. Glass effect and theme follow the calendar.
- Shown, hidden and kept on top from the tray menu. When Windows starts the app, only the widget appears.

## Tray

- Left click: the agenda for today and tomorrow above the taskbar, with Join for calls about to start and "Open calendar"; it hides on Esc or when focus leaves. Under each day's events, its open tasks (today also the overdue ones), with the tick and the title as in the widget.
- Right click: open calendar, show or hide the widget, keep the widget on top, start with Windows, quit.
- Closing the main window hides it to the tray.

## Look and feel

- Theme: system, light or dark, in Settings or from Ctrl+K ("Theme: Dark"); the widget follows. There is no theme button on the toolbar.
- Style (Settings → Style): Classic, Paper, Obsidian, Showcase, Monochrome. Each style has a light and a dark version and follows the theme; the widget, the tray agenda and the alert follow the style. A style is a set of CSS variables on `<html data-style>` (`src/styles/styles.css`, `src/shared/lib/appearance.ts`); the classic values are in `src/styles/global.css`. In the settings each style has a small preview drawn with its own variables.
- Fonts (Settings → Style): one font for headings and numbers (period title, day numbers, the widget clock), one for text. "Style default" uses the style's pair: Segoe UI (Classic), Cormorant Garamond + Inter (Paper), Manrope (Obsidian), Unbounded + Onest (Showcase), Geist Mono + Geist (Monochrome). Unbounded and Cormorant Garamond are offered for headings only. The fonts are variable WOFF2 files from `@fontsource-variable` packages (SIL Open Font License 1.1), built into the app; letters a font lacks (Arabic, Devanagari, Bengali, Chinese, Japanese) come from the Windows fonts of that script. The choice is kept per computer, like the theme.
- Glass effect (on by default): the Windows Acrylic backdrop in the main window and the widget; the main window turns opaque when it loses focus, as Windows does.
- Right-to-left layout for Arabic: all spacing uses logical CSS properties.
- The period title keeps its full length in every language down to the smallest window (760 px): the search field folds into a magnifier and the view tabs into a menu when the calendar panel is 1160 px or narrower, the side panel folds away at 960 px (`src/ui/Toolbar.module.css`, `src/ui/Search.module.css`, `src/model/sidebar.ts`).

## Languages and regions

- 13 languages: English, Russian, Ukrainian, Belarusian, Spanish, French, Portuguese, German, Japanese, Chinese (Simplified), Hindi, Arabic and Bengali. The language follows Windows and can be changed in Settings. The tray menu, the browser sign-in page and Google's consent screen follow it too.
- Dates, the first day of the week, 12- or 24-hour time and digits follow the region.
- The translations were written by Claude and are not yet checked by native speakers.

## Offline

- The last 80 Google responses are cached, so the calendar opens and shows the last loaded weeks without a network; a banner says "Offline. Showing data from …". The cache is cleared on sign-in and sign-out (`src/shared/api/cache.ts`).

## Settings

Gear button in the toolbar. Settings open in a window of their own without a frame, in the middle of the calendar window and above it; it can be dragged by its header (the cursor shows four arrows there) anywhere on the screen, also outside the calendar. × or Esc closes it, hiding the calendar to the tray closes it too; each opening starts in the middle again. Second time zone, week numbers and holidays changed there reach the calendar window at once (bus event `display-changed`). In the browser (`npm run dev`) Settings are a dialog over the page, dragged by the header inside the page (`src-tauri/src/settings.rs`, `src/settings/SettingsWindow.tsx`, `src/ui/useDraggable.ts`).

The window is 720 × 560: the list of sections at the start edge (on the right in Arabic), the options of one section next to it. A click opens a section, ↑ and ↓ move along the list; Look is open first. A new language reloads the window, and the section that was open stays open. What was typed or chosen in a section stays while another one is open. Only the open section scrolls, the header and the list stay in place (`role="tablist"` and `role="tabpanel"` in `src/ui/Settings.tsx`).

The sections:

- **Look**: theme, style, the two fonts, glass effect.
- **Calendar**: language, second time zone, week numbers, holidays (a country or "Don't show"), calendar subscriptions.
- **Reminders**: event notifications, hide titles in notifications, hard-to-miss alert (off, calls only, all events), reminder sound (off, Windows, Chime, Bell, Marimba, your own file).
- **Quick access**: the quick add shortcut, the desktop widget, keeping it on top, starting with Windows. The last three are the same switches as in the tray menu, whose check marks follow (`get_desktop`, `set_widget`, `set_autostart`); in the browser they are off. Starting with Windows writes only the current user's `Run` key, even when the app runs as administrator.
- **Help**: "Write to us", in the app only "Open log folder", and the switch "Send anonymous usage statistics" with a plain list of what is sent (see [Usage statistics](#usage-statistics); in the browser it is off and locked). "Write to us" is a form for a suggestion, a problem or a question: the kind, the text, "Open in mail" and "Copy the text". "Open in mail" opens a letter to support@calmcalendar.co.uk in the user's own mail app (`mailto:`), with the subject "Calm Calendar 0.12.4: Problem" and, under the text, the app version, where it was installed from (Microsoft Store or installer), the interface language and the WebView2 and Windows line. The app sends nothing itself: the user sees the whole letter and sends it. A text too long for a link (about 1900 characters after encoding) is put on the clipboard, and the letter opens with "(Paste the copied text here: Ctrl+V)" in its place. "Copy the text" copies the whole letter for a web mailbox and shows the address. The text stays in the form after sending (`src/ui/FeedbackForm.tsx`, `src/shared/lib/feedback.ts`).
- In a low window the open section scrolls.
- Under the list of sections: the app version ("Version 0.17.0"), the same number as in `package.json`, `tauri.conf.json` and `Cargo.toml`; it can be selected and copied (`src/shared/lib/version.ts`). Under it, "What's new" opens this version's notes in the browser: `https://calmcalendar.co.uk/whats-new.html#v<version>`. The page is built from `CHANGELOG.md` with the website (`scripts/build-site.mjs`, `scripts/lib/changelog.mjs`), in English only.

## Keyboard shortcuts

`←` `→` back and forward, `T` today, `D` `W` `M` `A` Day, Week, Month and Schedule, `N` quick add, `Ctrl+K` command menu, `Ctrl+F` or `/` search, `Ctrl+Z` undoes the last move or delete while its line is shown, `Esc` closes a card, form or dialog, `Enter` in quick add creates and `Ctrl+Enter` opens the form. They work with any keyboard layout.

`?` (or "Keyboard shortcuts" in the command menu) opens the list of all shortcuts in four groups: Calendar, Create, On an event, Anywhere. The quick add shortcut is shown as chosen in Settings, and not at all when it is off. Keys of a combination read left to right in Arabic too. `?` in a text field is just a character (`src/ui/Shortcuts.tsx`, `src/shared/lib/shortcuts.ts`).

Events without the mouse (`src/app/useEventKeys.ts`, `src/shared/lib/spatial.ts`, `src/model/keyboard.ts`): every event block is a button, so Tab reaches it and Enter or Space opens the card. With no event chosen, `↓` picks the first event of the view and `↑` the last. On an event the arrows move to the nearest event on screen in that direction (left and right: the next day, the event closest in time; up and down: the same column first), in Day, Week, Month and Schedule and right to left as well; `←` `→` change the week only when no event is chosen. `E` opens the form of the event, `Ctrl+D` the form of a copy, `Delete` the card with Delete already focused (Enter deletes, Ctrl+Z brings it back; a series asks "this event or this and following" as usual). When the card or form closes, the focus goes back to the same event.

Quick add from anywhere: a shortcut for the whole of Windows (Ctrl+Alt+Space by default; Ctrl+Shift+Space, Alt+Shift+Space or off in Settings) opens a small quick add window over any app, even when the calendar is in the tray. The window appears in the upper third of the screen with the mouse, the same line and preview as in the sidebar; Enter creates and hides it, Ctrl+Enter opens the full form in the main window, Esc or a click elsewhere hides it. At start, if the chosen shortcut is taken by another app, the next free one from the list is used and saved; choosing a taken one in Settings says so and keeps the old one. Until the calendars load the window shows "Loading…" instead of the line (`src-tauri/src/quick.rs`, `src/quick/QuickWindow.tsx`, `src/shared/lib/hotkeys.ts`).

Command menu (`Ctrl+K`, also from a text field): one line for a date in words in any of the 13 languages ("nov 20", "fri", "завтра"; the same parser as quick add), "Create …" (the full form filled from the line), "Search for …", New event, Today, the four views, Keyboard shortcuts and "What Calm Calendar can do"; typing a name also finds "Free time" and "Theme: Light / Dark / System". Arrows choose, Enter runs, Esc closes (`src/ui/CommandMenu.tsx`, `src/shared/lib/commands.ts`). With an event chosen (the focused event block, or the open card) in a calendar you can change, its name is above the list and its actions come first: Move to tomorrow, An hour later (events with a time), Add Google Meet (events without a call); the 12 colors ("Color: Tomato", "Color: Calendar color") show up when the line matches their name. A series changes only this occurrence, as when dragging; an error goes to the banner.

## Errors and the log

- Errors are shown where they happen, in the interface language: a banner over the calendar for loading problems (with the calendars or accounts that failed), a line in the form for saving problems, a note in the sidebar for an account whose sign-in expired.
- If a window fails to draw, it shows "Something went wrong" with "Restart window" (and "Open log folder" in the main window) instead of a blank page; what was saved is already in Google.
- A log file in `%LOCALAPPDATA%\com.arseni.calmcalendar\logs\calm-calendar.log` (1 MB per file, the last 5 kept): app start with the version, sign-in and sign-out, failed Google requests (method, the request path without ids, the error), failed commands, window errors with their stack, crashes. No event titles or descriptions, no tokens; accounts appear as `a***@gmail.com`; a network error is written without the request address, which holds calendar and event ids (`without_url` in `src-tauri/src/error.rs`), and for an .ics subscription only the site's address goes to the log, never the link with its key (`src-tauri/src/feeds.rs`). Libraries only log warnings and errors. Settings → "Open log folder" opens it for a support email (`src-tauri/src/logging.rs`, `src/shared/lib/log.ts`).

## Privacy and permissions

- Two required Google permissions: calendar events (`calendar.events`) and the calendar list (`calendarlist.readonly`). Holidays, travel time, shared meetings and guests work within them.
- Three optional ones, each asked for by the feature that needs it and each can stay unticked: `tasks`, `drive.file` (only files the app itself uploaded) and `calendar.events.freebusy`.
- The Rust proxy lets the interface reach only the Calendar API, the Tasks API and single Drive files (`/calendar/v3/`, `/tasks/v1/`, `/drive/v3/files/…`).
- Calendar data never reaches us: the app talks to Google directly, and to the sites of .ics subscriptions you add. The only thing it sends to a service of ours is anonymous usage statistics (next section). Privacy policy: https://calmcalendar.co.uk/privacy.html.

## Usage statistics

Why: the Store numbers do not say how many people who start the app reach a working Google sign-in and stay. The app answers that with a few anonymous events sent to a service of our own.

- On by default. Settings → Help → "Send anonymous usage statistics" turns it off: sending stops and the events still waiting are deleted (`set_usage_stats`, `usage_stats` in `settings.json`). A `settings.json` that cannot be read counts as off, not as the default, and stays off when another setting is saved over it. The settings and `telemetry.json` are written to a temporary file and renamed, so an interrupted write cannot damage them.
- Who is told and when. A new install: a line on the sign-in screen with a "Turn off" link right there (Settings open only after sign-in), and a line on the first-start card. An install that updated from a version without statistics: a notice card in the corner of the main window, and nothing is sent until its owner answers "OK" or "Turn off" (`stats_notice`, `stats_notice_answered`; `src/model/stats-notice.ts`, `src/ui/StatsNotice.tsx`). The card has no close button; the first-start card and the rating card wait behind it. Using the switch in Settings answers the notice too, and the card goes away. An update straight from version 0.4 (one account, no `accounts.json`) counts as an update, not as a first run. In the browser `calm.mockStatsNotice` in localStorage plays the notice.
- What is sent with every event: a random install id (UUID v4 made on the first launch, not tied to the email, the account or the device; it lives in the settings folder, so removing the Store package deletes it, while the .exe and .msi uninstallers leave it), the event name, its time, the app version, the interface language, the Windows version (`10.0.26100`) and the package (`store` or `installer`).
- The events, a fixed list (`EVENTS` in `src-tauri/src/telemetry.rs`, the same list in `analytics/src/events.ts`; a Rust test keeps them in line): `app_started` (once a UTC day), `widget_on` (with it, when the desktop widget is shown), `first_launch` (only on a computer where the app has never run), `sign_in_started`, `sign_in_step` with `step` (browser_opened: the Google page was handed to the browser; page_reopened: "Open the sign-in page again" was pressed; code_received: the browser came back from Google with the code; sent as each step happens, so a sign-in that never ends still shows where it stopped), `sign_in_ok`, `sign_in_failed` with `kind` (cancelled, timeout, denied, missing_scope, google_error, network, other; none of the sign-in events is sent when a signed-in account is asked for one more permission), `event_created` with `via` (form, or quick_add for the sidebar line, the quick add window and the desktop widget; new events only), `alert_shown`, `settings_changed` with `key` (style, language, widget), `error` when an operation fails, with four codes: `op` (a Google request by what it did, such as events_list or task_create, from its method and the path without ids, `google_op`; or drive_upload, reminder_sound), `kind` (`Error::kind`), `status` (Google's HTTP status from a list, otherwise other; none for an error that is not Google's) and `reason` (Google's reason code, such as rateLimitExceeded, kept apart from the text in `Error::Google`; an unknown one goes as other). An expired sign-in and a cancel are not errors. The same four codes go once a UTC day per install (`errors_today` in `telemetry.json`), so a failure that repeats offline does not fill the queue. `panic` when the Rust part crashes, with `place` (the file relative to its crate and the line, such as `src/sync.rs:214`, `tokio-1.48.0/src/runtime/park.rs:12` or `library/core/src/option.rs:2011`; any other path, which could hold a folder name of the person, goes as other; `panic_place`) and `count`. The panic hook (`logging::install_panic_hook`) writes the event to `telemetry.json` before the app ends (release builds abort on a panic), and it goes at the next start. `window_error` when a window meets an error it did not handle (an `error` or `unhandledrejection` event of the window, or a failed render caught by the error screen), with `type` (a built-in JavaScript error type such as TypeError, otherwise other), `window` (the label of the window that called, taken by Rust, not from the window's words) and `frames` (up to three positions in the app's built script files, such as `index-B1a2.js:1:2345`, or none; `src/shared/lib/crash.ts`, the `window_failed` command), and `count`. A rejected promise counts only when it holds a script error: a command that failed in Rust is an `error` already. The same crash goes once a UTC day per install with the number of times it happened that day (`crashes_today` in `telemetry.json`): a repeat raises the count of the waiting event, and once that event has left, it is queued again with the time of the first, so the server replaces the count in its row.
- Never sent: anything from an event, a task or a file, the email, tokens, the text of an error, anything typed. A name or a value outside the list is dropped in the app and again on the server. The free-form values (`place`, `frames`, `count`) must match a strict pattern instead of a list, the same in Rust and on the server (`Matching` in `telemetry.rs`, `matching` in `analytics/src/events.ts`): only paths of source files, script file names and digits pass, never free text. Both sides are tested against the same values (`analytics/test/crash-values.json`).
- Sending (`src-tauri/src/telemetry.rs`): events wait in `telemetry.json` in the settings folder (at most 200, the oldest are dropped) and go in batches of up to 50 to `https://stats.calmcalendar.co.uk/v1/events`: 15 seconds after start, then every 30 minutes; after a failure the retry comes in a minute and backs off to 30. A batch leaves the queue only when the server stored it or refused it (400, 413); any other answer, such as a block page or a redirect from what stands in front of the server, keeps it, and redirects are not followed. Only a release build with the identifier `com.arseni.calmcalendar` and the signing key sends: development (`.dev`), test (`.e2e`) and debug builds never do, and neither does a build somebody compiled for themselves. Every batch carries the HMAC-SHA256 of its body under that key (`CALM_STATS_KEY` at build time, a repository secret) in the `x-calm-signature` header. The interface reports through the `track` command (`src/shared/lib/track.ts`).
- The service (`analytics/`, a Cloudflare Worker with a D1 database, deployed apart from the app): takes only batches signed with the key of the official build (the `STATS_KEY` secret; an unsigned request gets 401 before the database is touched), checks every batch, stores one row per event with the two-letter country code from Cloudflare and never reads or stores the IP address; a daily cron deletes rows older than 13 months. Daily limits stand behind the signature, because the key can be dug out of an installed app: 300 events an install, 15,000 events and 2,000 installs a UTC day (`analytics/src/limits.ts`). Above a limit nothing is written; a full day answers 429 and the apps keep their events for later. `GET /dashboard` (in Russian, `?lang=en` for English; event codes, countries and languages are shown as names) shows active installs by day and week, the funnel from first launch to first event, retention of new installs by the week of their first launch (installs that updated from a version without statistics are in no cohort), versions, languages, countries, packages, Windows releases, crashes (where they happened, how many times, on how many installs, in which versions and when last; not repeated in All events), errors (what failed and how, the most widespread first, with the versions they came from; not repeated in All events), the sign-in steps in the order they happen, sign-in failures and how much of today's limits is used; it is behind Cloudflare Access and checks the Access token itself. How to deploy: `analytics/README.md`.
- The place of a window crash in our sources: the build writes hidden source maps (`build.sourcemap: "hidden"` in `vite.config.ts`) and moves them out of `dist/` to `sourcemaps/`, so they never ship inside the app. The release workflow packs them as `calm-calendar-sourcemaps-<version>.zip`, attaches it to the GitHub release of the version and keeps it as a workflow artifact. `node scripts/crash-source.mjs <unpacked folder> "<frames from the dashboard>"` prints the file, line and column in `src/` for each frame (Node's own `SourceMap`, no extra packages).

## Installation and updates

- Installers for Windows (`.exe`, `.msi`) on GitHub Releases, and the Microsoft Store: https://apps.microsoft.com/detail/9N5HZ8P1QRMW (MSIX package, `docs/msix.md`). The website's main button leads to the Store page.
- Starts with Windows if enabled in the tray menu (through a StartupTask in the Store package).
- Rating in Microsoft Store, the Store build only (a package signed by the Store; the installers from GitHub never ask): two weeks after the first day of use a card "Enjoying Calm Calendar?" shows in the bottom corner of the main window, without taking the focus and not while the first-start card is open. "Rate in Store" opens the Store's own rating dialog over the window (`StoreContext.RequestRateAndReviewAppAsync`; when Windows refuses it, the app's review page in the Store app), "Not now" or the cross closes the card. After either answer it never shows again (`calm.rating` in localStorage: the first day and the answer). Nothing is sent anywhere by the app itself (`src/model/rating.ts`, `src/ui/RateCard.tsx`, `src-tauri/src/store.rs`). Not checked yet in a package installed from the Store: the dialog needs a Store-signed install.
- What changed in each version: `CHANGELOG.md`; for users, the "What's new" page of the website (https://calmcalendar.co.uk/whats-new.html) and the link to it in Settings.

## Not there yet

Planned next: picking an existing Google Drive file from a list, Outlook accounts (not only .ics links), location suggestions and a map in the card, native-speaker review of the translations.

## Tests

- Unit tests (`npm test`, `cargo test`), including property tests on random inputs (fast-check, proptest) and tests of single interface components (Testing Library).
- Interface tests in Chrome on mock data with a fixed clock, on every push (`e2e/ui`, README → Checks). The mock data has Google Tasks too: two lists in the personal account, one in the work one; `calm.mockFeatures` in localStorage starts the accounts without optional permissions.
- Tests of the real app on Windows under Edge WebDriver, without Google: main window, widget, hard-to-miss alert, tray agenda, tasks in the side panel and a task dragged onto a day with the pointer of WebView2, the log without personal data (`e2e/app`, on pull requests that change the app and weekly). The system file dialog of "Upload from computer" and the Google consent screen are not covered by any automatic test.
- The statistics service has its own tests inside the Workers runtime with a local D1 (`analytics/test`, `npm test` in `analytics/`; a separate CI job).
- Mutation tests of the unit tests: StrykerJS for TypeScript, cargo-mutants for Rust; on pull requests and weekly; a surviving Rust mutant in a pull request's changed lines fails the check (README → Mutation tests).
