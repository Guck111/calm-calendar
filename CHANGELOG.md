# Changelog

What changed in each version of Calm Calendar, newest first. The section of a version goes to its page on GitHub Releases, so write for people who use the app. Before a release, move "Unreleased" under the new version number and date.

## Unreleased

### Fixed

- **Trying again after a lost connection no longer sends the same change twice**: if the connection broke while an event was being saved, moved or answered, Google may already have the change. When you try again without closing the app, it first looks at the event in Google and sends only what is missing, so your guests should not get a second email about the same thing. If a new event may have been added without an answer, the app says so and asks you to look in the calendar. If you put a field back after such a save and the event in Google is different from your form, nothing is saved, your text stays in the form, and the app asks you to open the event again.
- **The log goes on when it is full and Windows keeps apps on another drive**: if Windows was set to install new apps on a drive other than C:, the log of the app from Microsoft Store took no new lines after it grew to 1 MB, so it could not help to find a later problem. In rare cases the app did not open at all because of it. Now a new log is started, as on drive C:.
- **What you type in a task is no longer lost when it cannot be saved**: without a connection, or when Google refused, a new task disappeared and a changed title, note or date went back to the old one. Now your text stays in the task or in the line of the new one, so you can try again. If a new task may have been added without an answer from Google, the app says so and asks you to look in the list first.
- **The app opens even when its log cannot**: if Windows did not let the app open its log, or another program held a full one, the app closed at the start and did not say why. Now it opens and works without the log.

## 0.22.3 — 2027-01-01

### Fixed

- **Signing in works when Windows keeps apps on another drive**: if Windows was set to install new apps on a drive other than C:, the app from Microsoft Store could fail to save your Google account, your settings and your own reminder sound. The sign-in then ended with a message that the account was not saved. Now all of this is saved. If your account was not saved before, sign in once more after the update.

## 0.22.2 — 2027-01-01

### Changed

- **Letting go of an event or a task sounds like a drop of water**: with "Quiet sounds" on, moving something in the calendar used to end with a dull thud. Now it is a short, light drop with a quiet echo.

### Fixed

- **On Windows 11, the icon by the clock should no longer hide after an update from Microsoft Store**: each update used to put it under the arrow again. With the update to this version it hides once more: drag it from under the arrow back to the clock. On Windows 10 it may still hide after an update.
- **A clear message when a series was moved, or its event deleted, on another device while you were editing that event**: saving "This event" could end with "Google returned error 400", and opening the event again did not help until the calendar was updated. Now the app says that the series has changed and updates the calendar. If the event is still there, open it again and make your change.

## 0.22.1 — 2026-12-31

### Added

- **Task lists can be collapsed**: the arrow next to a list's name in the task panel leaves only the name and the number of open tasks. The calendar still shows those tasks, and the app remembers what you collapsed.

### Fixed

- **A click on a reminder in the notification center of Windows opens the calendar**: it opens on the day of the event, also after you quit the app. Before, only a click on the pop-up worked, so with Do not disturb on, or when the pop-up was gone too soon, the reminder just left the list. An app started as administrator still hears only the pop-up.
- **You see at once why a file was not uploaded**: when "Upload from computer" failed, for example without internet, the message was hidden behind the bar with "Save" until you scrolled the form. Now it is in that bar, always in view.
- **When a save asks you to choose the repeat again, the form takes you to it**: this happens when a series gets another time zone and its repeat cannot be moved exactly. The "Repeat" field could be out of sight above, and you had to look for it. Now the form scrolls to it, and you can choose at once, also with the keyboard.
- **A file that finishes uploading after you press "Cancel" stays out of the event**: if the event was still open, the file was attached to it, and the next save kept it. Now it goes to the trash in Google Drive.

## 0.22.0 — 2026-12-30

### Changed

- **What you delete stays off the screen, also without a connection**: an event deleted offline used to come back until the network did, as if nothing had been deleted. Now it is gone at once and leaves Google when it can, also after a restart. Until then it cannot be changed in the app, unless you bring it back.
- **You see what has not reached Google**: a bar over the calendar counts the deletions that wait, and "Show" lists them with the reason: no network, an account to sign in to, or Google did not allow it. "Restore" brings an event back. × hides the bar: it returns at the next start if something is still in the list, or as soon as one more deletion does not go through.
- **An event Google does not let you delete no longer comes back by itself**: it stays hidden, named in red in that bar, until you restore it.
- **An event that has become a different one in Google is not deleted**: for example, you deleted Monday's lesson offline, and on your phone the lessons were moved to another hour. The app shows the lesson and says why.
- **No cancellation emails about meetings that are over**: deleting a past meeting or one past day of a series writes to nobody. "This and following events" still sends the guests the cancellation.
- **Signing out asks first when a deletion has not reached Google**: the app names the events, and you can stay signed in until they are gone. If you sign out anyway, they stay in Google, and nothing about them is left on the computer. Before, such a deletion waited for your next sign-in; one still waiting that way when you update is forgotten, and its event stays in Google.
- **A meeting in two of your accounts**, deleted in one and changed in the other: the app now names both accounts.
- **The privacy policy says what is kept about a deletion**: the title, the time and the identifiers of the event and its calendar, without guests and description, until the deletion reaches Google or you undo it. A note that an event was not deleted, or had been moved, stays until you close it, or for seven days.

## 0.21.5 — 2026-12-30

### Added

- **A link to GitHub in Settings → Help**: "Problems and ideas on GitHub" opens the list of issues of the project in your browser.

### Fixed

- **The background of the calendar no longer jumps when you open Settings or another program**: with the glass effect on, the calendar turned opaque, almost white or almost black, each time its window lost the focus. Now the glass stays as it is. On Windows 11 the paler text of the title bar shows that another window has the focus.
- **Search no longer finds an event you have just deleted**: while the "Undo" message was shown, search still found the event. You could open and change it there, and it was deleted all the same, with your change. Now it leaves the results at once, and "Undo" puts it back.
- **The next "Undo" message no longer closes too early**: if you had moved the mouse over the message and then deleted or moved another event at once, the next message could close after 4 seconds or less, and the deletion went to Google. It also stays while the mouse is over it when both events have the same name.
- **"Moved: …" no longer appears for an account you have just signed out of**, when Google confirmed the move only after the sign-out.
- **An event made a series on your phone is no longer lost to an earlier deletion**: you deleted a single event, and it was made a repeating one on another device before the deletion reached Google, for example while you were offline. The whole series was deleted. It could also happen the other way round: you deleted a day of a series with the following ones, the series was made a single event on a later day, and that event was deleted. Now it stays, and the app says why it was not deleted.

## 0.21.4 — 2026-12-29

### Fixed

- **The desktop widget no longer gets stuck above other windows after Win+D**: with "Keep the widget on top" off, it could stay in front of everything, maximized windows too, until you turned that switch on and off or started the app again. It took another program with a window that is always on top and raises itself, such as a replacement taskbar. A widget that is stuck now is freed by the update.
- **A window that comes back after a crash stands as your settings say**: "Keep the widget on top" changed at that moment counts, and a replacement taskbar cannot leave the window stuck above the others.

## 0.21.3 — 2026-12-29

### Changed

- **The privacy policy no longer promises that uninstalling the Microsoft Store version removes everything**: Windows usually deletes the app's data with it, but some may stay, for example if you had the version from GitHub before. The policy names the two folders to delete by hand once every version is uninstalled, and says to send us the install number before that if you want your statistics deleted. Nothing changed in the app.

### Fixed

- **A window that crashed comes back by itself**: when the part of Windows that draws the app's windows fails (Microsoft Edge WebView2), the window opens again where it was, usually within seconds, and a hidden one stays hidden. Before, the calendar stayed empty until you quit the app and started it again, and nothing was refreshed or reminded of anew. Reminders already planned stay, and a deletion on its way to Google is not sent twice. What was typed in an open form is lost. If a window keeps crashing, the app stops after three times in ten minutes and says so; opening the window tries again.
- **The desktop widget gets its events also when the windows were slow to open**: since 0.20.8 it could stay on "Loading…" then until the app was started again. The widget, the tray agenda and quick add now ask again by themselves when they are left waiting. A window that Windows refuses to open the first time on a busy computer (Settings, quick add, the tray agenda, a reminder) is tried once more.
- **A day you deleted from a series stays deleted when you change the series**: after you gave a series another time or repeat, Google brought the deleted days back without a word. Now they stay deleted, the ones deleted on your phone too, and your guests get no extra email about them.
- **When the app can only guess which day was deleted, it names the days that may be back**: when you move a series to another day or time zone, choose other days for its repeat, or give a new time to a series that someone else organizes or that got extra dates in another program. It names the coming ones, for you to check. Before, "This and following events" guessed, and could take away a meeting nobody had deleted.
- **"This and following events"** is saved faster when many days of the series were deleted. If the day you opened was cut off from the series, or the repeat you are changing was changed elsewhere, while you had the event open, the app says so and saves nothing; before, the form could close as if it was saved.
- **A series given another time zone keeps its meetings when they are on another date there**: a weekday meeting at 23:15 in Warsaw falls on Tuesday to Saturday in Tokyo, so when you put it on that date in the new zone, the repeat and its end move too, and the form shows it before you save. Before, the last meeting could be lost, one more could appear, and a place or a time you gave to one day could go to another. When the repeat cannot be moved exactly, like "the second Tuesday of each month", nothing is saved and the app asks you to choose it again.

## 0.21.2 — 2026-12-28

### Fixed

- **An event typed right after the app starts can be saved**: the form opened before your calendars had come from Google showed a calendar, but Save kept saying there was none to add events to. Now the event goes to the calendar the form shows, and what you typed stays.

## 0.21.1 — 2026-12-26

### Changed

- **The privacy policy says more exactly what the app keeps**: what stays on your computer after you sign out or uninstall, and that without a network the app's access at Google stays until you remove it in your Google Account. None of this is new in the app.

### Fixed

- **A meeting between two of your own accounts no longer splits in two** when you move it: the new time goes to the account that organizes it, and Google passes it on to the other one. The calendar of that account has to be shown in the app, and to be its only calendar with the meeting.
- **A guest you added in Google Calendar gets the email about a new time** of a meeting you organize also when you drag it or move it from Ctrl+K before the app has seen that guest. The same goes for the email about a cancellation when you delete the meeting.
- **Calendar subscriptions with many or old repeating events no longer slow the app down**: they are read faster, the weeks turn at once, and the window answers while the events of a large calendar are put on their days.
- **A deletion that waits for the network no longer takes a meeting you decided to keep**: when a meeting is between two of your own accounts, or two of your accounts have the same calendar, a change of it, or a second deletion taken back with Undo, now takes back the waiting deletion whichever of the accounts it was chosen in.
- **A power cut no longer leaves the list of your accounts or the app's settings files empty**: a new file is on the disk before it takes the place of the old one.

## 0.21.0 — 2026-12-25

### Added

- **Korean**: the interface, dates and quick add in Korean. Type "내일 오후 7시 저녁 식사" or "12월 24일부터 26일까지 휴가", with or without spaces. The language follows Windows and can be changed in Settings → Calendar → Language. If Korean is among the languages of your Windows, a small card in the corner says so once after the update: its button opens the language setting.
- **The whole app works without a mouse**: Tab stays inside an open card, form or window instead of wandering under it, and when it closes you are back where you were. After you delete an event, a task or a guest, you are on the next one, not at the start of the window, and after you save or close a task the keyboard stays on it. The arrow keys choose in the views, the colors, the lists of Settings and the search results, where the chosen one is marked and Enter opens it.
- **Screen readers say more**: the full date of a day in the small month and which day is open, the day an event is on, the new week after you turn the page, "Saved" after you save an event, how many search results there are and which one is chosen, what is loading, and every error.
- **You see where the keyboard is**: "New task", "New subtask" and the line of the widget show a frame while you type. In the contrast themes of Windows the focus is seen on today in Schedule and on the open day in the small month.

### Changed

- **Updates are offered sooner**: the Microsoft Store version asks the Store every four hours instead of once a day, so a version that came out just after a check no longer waits until the next day. In every version, an update found before you closed the app is offered again soon after the next start, not only after the next daily check. Thanks to alabotski on GitHub for the log and the detailed report.
- **A week full of events answers faster**: opening a card, dragging and turning the page take less time when hundreds of events are on screen and the time format is "Automatic".
- **Long task titles can be read in the side panel**: a long title wraps to a second line instead of being cut to a fragment, and when you open a task, its title and notes grow with their text. Some corners, heights and gaps of the panel follow one scale.
- **AM and PM are named once in a range**: "2:30–3:30 PM" instead of "2:30 PM–3:30 PM", in every language with 12-hour time, so the time fits narrow events of the week. A range from morning to afternoon still names both.
- **The example in the quick add field of the side panel is seen whole** in every language: it is shorter, "e.g. Fri 7pm dinner" instead of a longer one cut off in the middle.
- **If you have both the `.exe` and the `.msi` version from GitHub** and remove the `.exe` one of 0.20.8 or earlier, leave "Delete the application data" unticked, or update it first: once the `.msi` is updated to this version, the older uninstaller no longer sees it and would delete the settings they share.

### Fixed

- **What you type in a task is no longer lost** when your Google sign-in expires, also if the app finds it out only as you save, when you click another task in the widget, or when Google is only just answering about a new task. A subtask you were typing is there at once after you sign in again.
- **Quitting from the tray sends your last changes to Google**: a second quick change of an event or a task that still waited for the first one was lost. An event you have just deleted goes at once too, without waiting for "Undo" to disappear, and guests still get access to the files of an event you have just saved. The windows go at once, and the app ends within 5 seconds, also when the network hangs.
- **Quick changes in a row end as you left them**: a task ticked and unticked at once, or an event dragged and then saved with another time, could keep the first change in Google on a slow connection. When two quick changes of a task do not reach Google at all, the task goes back to what Google has. Before, the first of them stayed on screen.
- An event you saved to another calendar and deleted right away leaves the screen at once and is deleted there too, also when you quit the app right after.
- **"This and following" deleted without a network is deleted after a restart too**: if you quit before the network was back, the next start said it could not delete the event, and the days came back. A deletion still waiting from the previous version goes as well.
- **A later day of a recurring event keeps a change made right after "This and following"**: dragged or renamed before the calendar had read the new days, it could go back to its old time or name. The same holds after a second such change, which the form refused with "the repeat ends before the event starts", and Undo gives the day the time it has now.
- **An event of every day keeps its changed days when "This and following" gives it another time zone**: when the new zone had another date at that moment, a day you had cancelled could come back, and a moved or renamed one could land on the wrong day.
- **Esc closes one window at a time**: over an event form, the command menu, "Free time" and the list of shortcuts no longer close the form with what you typed, nor does the form close the side panel under it in a narrow window. While a form is open, the command menu offers only commands that keep what you typed.
- **One key press does one thing**: Enter on a search result opened the event and at once its form. The same press, or a key held a little longer, no longer presses a button in the window it has just opened, answers "Delete?" by itself or closes all the reminders at once. With an event card or another window open, or the side panel pulled out in a narrow window, `/`, Ctrl+F and the keys of the calendar no longer act on what is under it.
- **Typing in Japanese, Chinese and other languages with an input method**: Enter that confirms a word no longer adds an unfinished task or event, and Esc that takes a word back no longer closes the form or clears the line.
- **Quick add no longer takes a word for a month or a sum for a year**: "Fri 10:30 marketing meeting" went to 30 March, "5 Nov 18:00 dinner" to 18 November, «5 ноября 1500 руб» to the year 1500. The number in "Fri 5% off" and "Sat 10 km run" stays in the title, and "at 7.30" is half past seven, in Hindi and Bengali too.
- **Quick add takes the parts of a phrase in any order**: "fri 5 friends at 7" is at seven with five friends, «sala 5 sexta às 19h» is not from five in the morning to seven in the evening, «7 вечера» needs no «в» and «11 ночи» is 23:00, and in Spanish, French and Portuguese «cours 2h demain 19h» lasts two hours from 19:00. In French and Portuguese a number without «h» before a day stays in the title: «salle 12 vendredi à 15h» is at 15:00, not from 12 to 15. In Portuguese «no dia» goes with the date, not into the title.
- **Quick add understands short days and months with a dot**: "Fri. 7pm dinner" or «ven. 19h dîner» left a dot in the title, and the hour in "Fri. 18 cinema" was not read.
- **Quick add in Spanish reads "21h" as a time**: «mañana 21h cena» became an all-day event. Also «21:30h», «9.30h», «9h-11h», «de 19h a 21h» and, in Portuguese, «21hs» and «9hs às 11hs». "2h" is still a length.
- **An example copied from a page works in quick add**: characters you do not see, which pages and messages put between words, no longer hide a calendar or a time.
- **"Your time" in the event form shows the right end** when an event starts in one time zone and ends in another, as a flight does. Such an event also shows each end by the clock of its city, on the card and in the form.
- When Google does not give the tasks of one of your accounts, they stay on screen, with the task you are editing, and are read again later.
- Notes and titles of tasks take no more than Google keeps, so a long one is not refused after you save it. When a paste is cut there, the app says so.
- A reminder no longer comes a second time when you turn event notifications off and on right after it.
- "Open log folder" opens the right folder in the Microsoft Store version. Before, Windows could say that the location is not available.

## 0.20.8 — 2026-12-23

### Fixed

- **"Too many requests" no longer empties the calendar**: when Google asks the app to slow down, all its windows wait together, a minute at first and longer if Google goes on refusing, and then update by themselves, a search too. Until then the events already on screen stay, and what you change goes to Google and shows on screen as before. A change of a recurring event may show only after the wait, and the app says so.
- **A deleted event no longer comes back when Google is busy with too many requests**: it stays off the screen, and the app deletes it in Google by itself after the wait. Before, the event returned and could then vanish at the next start without a word.
- **Paging with a held arrow or quick clicks is lighter**: the page turns at every step, and the events are read for the one you stop on. A single press loads at once, as before. Days and weeks next to the one you turned to are read with it, so the next steps show their events without waiting.
- **A change asks Google for much less**: after you create, move, edit or delete an event, the calendar window reads again only the calendars the change may have touched, not all of them.
- **The widget, the tray agenda and quick add read nothing from Google**: the calendar window, also when it is hidden in the tray, reads the events for them and sends them over. They show a change at once, open with the latest events, and a small window that is not on screen costs no requests.
- **One request instead of three**: on every update the calendar window asks Google for the events on screen, for the reminders and for the widget together. With the calendar at the current days and the widget on screen that is about a third of the requests.
- When the sign-in of one of several accounts expires, its events leave the widget and the tray agenda at once, not minutes later.
- **Your changes stay when the connection is lost**: without a network the calendar shows saved data, and now it has what you moved, added or deleted before. An event no longer returns to its old time, and a deleted one does not come back. A change of a whole recurring event may still show only once you are online.
- Without a network the widget shows the saved days it has also on a new day, and says that not everything loaded.
- After you remove the repeat of an event, its other days leave the screen at once, also while Google is busy and when you remove it from a later day.
- **No event shows twice while Google is busy or the network is gone**: a day with its own changes after "This and following", an event the app took back after a failed save, or one saved to another calendar after its answer was lost.
- A meeting deleted in one of your accounts stays away from it when the other account could not be reached.
- When Google's answer to a new event is lost and you save it again without "Remind even in Do not disturb", the mark is taken off.
- An all-day event stays on its day after Windows changes its time zone, also without a network.
- If the calendar itself fails to draw, the widget, the tray agenda and the reminders go on.
- Two quick changes of one event, such as a drag and a new color, both stay on screen, whichever answer comes first.
- Deletions left from the last time the app was closed go to Google one after another, and their events are not shown meanwhile.

## 0.20.7 — 2026-12-22

### Fixed

- The desktop widget no longer disappears with Win+D and "minimize all windows": it stays on the desktop, and you can click it, drag it and add events there.
- "Keep the widget on top" no longer fails to turn on at times after you typed in the widget.

## 0.20.6 — 2026-12-21

### Fixed

- Nothing new compared with 0.20.5. This version only renumbers the package so that Microsoft Store can publish the same update.

## 0.20.5 — 2026-12-21

### New

- **Separate glass settings for the calendar and desktop widget.** You can turn off the blur on the widget for better contrast and keep the calendar translucent. In the Calm style the calendar stays opaque. After the update, both switches start with your previous setting.

### Fixed

- Turning off glass now makes the widget fully opaque. Its corners stay the same in every style, with glass on or off.
- On PCs missing Microsoft Edge WebView2 Runtime, the Microsoft Store version now installs it over the internet and opens the calendar automatically. If installation fails, you can retry or cancel.

## 0.20.4 — 2026-12-20

### New

- **Try the calendar before signing in**: close the sign-in card to look at the views, change sample events and tasks, and set up the widget. The examples stay on your computer, never reach Google and disappear when you sign in or quit; your settings stay. When your last account signs out, the sign-in card comes back and reminders stop. When a sign-in expires, the app asks you to sign in again and shows no examples; the details entered in an open event form and the line typed in quick add, also in the widget, wait for you. Reminders still come for the events the app had already read, up to 48 hours ahead; if you quit and start the app again, they come back only after the new sign-in. Anonymous usage statistics count closing the card and trying the examples.

### Fixed

- **Reminders and calendars survive a fault of the Windows credential store**: when Windows did not give out the saved sign-in for a moment, the app took it for an expired one: the calendars of that account left the screen and its reminders could stop. Now its calendars, events, reminders and waiting deletions stay, the app says how old the events are, also in the tray agenda, and tries again, as it does without a network. A waiting deletion goes to Google as soon as the account answers again.
- **Reminders of an expired account keep coming beside your other accounts**: when the sign-in of one of several accounts expired, its reminders stopped. Now they still come for the events already read, up to 48 hours ahead.
- **Signing out of one account leaves the others alone**: the calendars of your other accounts could go away until the next refresh when the sign-in of that account had expired, and without a network their events left the screen. Now they stay, with their saved copy. The reminders of the account you signed out of, snoozed ones too, go at once, without waiting for Google.
- **A sign-out happens as a whole or not at all**: when Windows did not let the app delete a saved sign-in, the account could leave the list while its sign-in stayed on the computer, or the other way round. Now the account stays as it was, and the app says that it could not sign out, why, and what to do.
- **A deletion made while another account is signing out is not lost**: its "Deleted" line closed, and the event could stay in Google until the next start. Now it goes as usual.
- **The widget, the tray agenda and quick add say when they could not read your accounts**: at a start when Windows kept the list from the app, they stayed empty or asked to sign in. Now they say so, and a click tries again.
- **The widget and the tray agenda say when one account did not load**: with events of another account on screen, they said nothing. Now a line offers to try again.
- **A new event left open when the sign-in expired can be saved in another account**: when you signed in to a different account, the form still pointed at a calendar of the old one. Now it goes to a calendar of the account you signed in to.

## 0.20.3 — 2026-12-19

### New

- **An Update button that stays in view**: once a new version is out, "Update" appears at the bottom left, next to the time of the last sync, and stays there until the app is updated, also after "Later" on the update card. It asks first, as the app will close, update and open again, which takes a little time.
- **The Microsoft Store version updates from the app**: "Update and restart" on the update card and the Update button install the update through Microsoft Store. Windows asks you to confirm, then closes the app and opens it updated. Before, the card only opened the app's page in the Store. If the Store cannot install the update, its page opens as before.
- **Usage statistics count how a pending deletion meets a changed series**: when a deletion waiting to be sent is dropped because the series was split here or cut elsewhere, or is sent to a series changed since, the statistics say only which of these happened, never the event or the series. The privacy policy and the text in Settings list it.

### Fixed

- **Updates no longer crash the app**: when Microsoft Store closed the app to install an update, or Windows closed it to shut down, the app often crashed instead of quitting. It then lost usage statistics and window positions not yet saved, and could leave a copied sign-in link in the clipboard. Now it finishes this work and quits normally.
- **The Microsoft Store version opens again after an update**: when Windows closed the app to update it, the app stayed closed, and reminders did not come until you opened it yourself. Now it opens again by itself, as it was: with its window, or in the tray if the window was closed.
- **A pending deletion of a series no longer disappears silently**: if deleting an event of a series, or it and the following ones, failed, for example offline, and the series was then edited "this and following" from an earlier day, here, on another device or in Google Calendar, the deletion later did nothing and those events stayed. Now the app says that the deletion was not sent, so you can delete them again.
- **The widget, the tray agenda and quick add keep the newest calendar list**: when two refreshes overlapped and the older one answered last, these windows could show the calendars from before the last refresh, or an error that no longer applied. After a sign-out, a late answer could also bring the calendars back. Now only the answer to the latest refresh is shown.
- **No events of a signed-out account in the widget and the tray agenda**: when you signed out while these windows were still loading events, the late events of that account, and the month dots in the widget, could stay there and show up again after the next sign-in, until fresh ones loaded. A late failure could also show a loading error in the widget. Now an answer that comes after a sign-out is dropped.
- **The widget keeps saying how old the calendars are**: when an account's calendars came from the saved copy and on the next refresh Google was busy for that account, the widget's "Offline. Showing data from …" banner went away, although the calendars on screen were still the saved ones. Now the widget keeps the banner with the time of the saved calendars until the account answers again. The main window names that account in its error bar meanwhile.
- **A calendar you lost access to no longer keeps the app retrying**: when Google refused to show one calendar's events (for example, its owner stopped sharing it) while the other calendars loaded, the app retried several times in a row and the time of the last sync stopped moving. Now the error bar names the calendar, the app does not retry, and the sync time moves on.
- **A clean start after a sign-out in the widget and the tray agenda**: in the widget, a loading error stayed after you signed out, so an account you signed in with next saw it until its events loaded. When you signed out of one of several accounts, its events stayed in both windows until the next refresh, quick add still offered its calendars, and "Showing data from …" could keep the time of its saved data. Without a network, the main window kept that time as well, and the widget's "Offline" banner stayed even after you signed out of every account. The loading indicator also stayed on until a request sent before the sign-out answered. Now a sign-out clears the error; the events, calendars and saved-data time of that account go at once; and loading shows only for requests still in use.
- **The time of offline data counts only what is shown**: when the network dropped while a long calendar or task list was read in several parts, and it could not be shown, the "Offline. Showing data from …" banner could still give the time of its saved part. Now only data that reached the screen counts.
- **A sign-out leaves no saved calendar behind**: when the widget or the tray agenda was still loading as you signed out in the main window, its answer could be saved again, so that account's calendar stayed on the computer until the next sign-out. Now an answer to a request sent before the sign-out is not saved.
- **More weeks stay available offline**: every check for upcoming reminders saved its own copy of the events, which was never read again and pushed the saved weeks of the calendar out. Now these checks save nothing.
- **Google's rate limit counts as busy**: when Google answered a request with a 403 saying it got too many requests, the app took it as a refusal for good. A deletion was dropped and the event stayed, and a failed read of the tasks was not tried again a little later. Now the app keeps the deletion and tries again, as it does when Google is busy.
- **A failed deletion no longer removes an event you changed later**: if deleting an event failed, for example offline, and you then edited it, moved it, changed it from Ctrl+K, answered its invitation or undid a move, the app still deleted it after the next sign-in. Now a change that reaches Google keeps the event.
- **"This and following" no longer adds days to a series**: in a series ended by its number of repeats, deleting or changing "this and following" from a day after those repeats (a date added to the series, or a series shortened elsewhere while a deletion waited) turned the number into an end date, and days the series never had appeared. Now the series keeps its number of repeats; a waiting deletion that finds no days left says so, so you can delete them again.
- **Two quick moves of one event keep the last one**: when an event was dragged twice before Google answered the first move, the first move could reach Google last and win. Now the moves of one event go one after another.
- **Offline data is the newest you had**: when two reads of the same week overlapped and the older one answered last, it replaced the newer saved copy, so without a network the calendar could show older events. Now an older answer does not replace a newer saved one.
- **Retries come back when only part of the trouble is permanent**: when no calendar loaded because one was refused (for example, 403) and another one was busy at Google, the app did not try again, and the busy one stayed empty until the next refresh. Now it tries again, as it does when Google is busy for all of them.
- **Saving "this and following" without changes does nothing**: saving a meeting of a series "this and following" with nothing changed still sent the series to Google, and its guests got an email; from a later day it even started a copy of the series. Now nothing is sent.
- **"This and following" keeps changes made on another device**: when you opened a meeting of a series, its place, guests or time were then changed on your phone, and you renamed it "this and following", the app put back the old place, guest list and time. Now it sends only what you changed in the form.
- **Splitting a series keeps its changed days**: when you changed a series "this and following" from a later day, a meeting cancelled after that day came back, and a meeting moved to another day went back to its old date. Now cancelled days stay cancelled, and moved or changed days keep their own time and details in the new series, also when the series moves to another weekday. The meeting you changed it from keeps its own guests when you edit them: a guest of the series you had removed from that meeting alone is not invited to it again. Guests outside Google get an email about each such day, as the invitation to the new series has every day in it.
- **Your answer to one meeting stays with that meeting**: when you changed the guests of a series "this and following" from a meeting you had declined, all the following meetings showed as declined too. Now they keep your answer to the series, and only the meetings you declined stay declined. In your own series where only that meeting had guests, you stay as going in the following meetings, so Google Calendar does not ask you whether you are coming. The same goes for "this and following" from the first meeting of a series: the answers given to that meeting alone (yours included) no longer spread to the whole series, and each meeting you or a guest answered otherwise keeps that answer.
- **Saving a series again after a lost connection makes no second series**: when you moved a series to an earlier time from its first meeting and the connection broke before Google answered, saving again could start a second series next to the first, and the guests were invited twice. Now the series is changed once, and guests get no second email about a change Google already has. Choosing "this event" when you save again, or deleting that event, works too: before, it could end in an error, or the deletion seemed done while the event stayed.
- **"This and following" keeps the number of repeats**: in a series ended by its number of repeats, changing "this and following" could lose a meeting at the end when a date had been added to the series, or add one when the rule was one the app cannot edit, such as "every third weekday of the month". Now the new series has exactly the repeats left.
- **Adding a guest keeps what the others wrote**: when a guest had answered with a note or said they would bring more people, adding or removing another guest erased that note and the number of extra people. Now they stay. A guest who answered or changed their note while you had the event open also keeps the new answer, note and number of people they bring: before, saving put back the ones from when you opened the event.
- **A guest added elsewhere stays invited**: when someone added a guest to a meeting in Google Calendar while you had it open here, and you then changed the guests and saved, that guest was dropped. Now they stay, unless you removed them in the form.
- **A guest removed elsewhere stays removed**: when someone removed a guest from a meeting in Google Calendar while you had it open here, and you then changed the guests and saved, that guest was invited again. Now they stay removed, unless you add them again in the form. This works for a single meeting and for one meeting of a series; "this and following" still sends the guests the form shows to the new series.
- **Guests get Google's email when the form lists no one**: when you removed every guest from a meeting, they got no cancellation email. When someone added a guest to a meeting in Google Calendar while you had it open here, and you changed only its time, that guest got no email about the new time if the form showed no guests. Now Google emails them, as on the Google Calendar website.

## 0.20.2 — 2026-12-16

### Changed

- **More private diagnostic logs**: new log entries in release builds omit email addresses and message text. They still identify the operation, error type, window or location in the code to help diagnose problems. Entries written before this update, including those still in the current log file, may contain shortened email addresses and the text of error messages.
- **Tighter limits for the app's windows**: the calendar, the widget, the reminder, the tray agenda, quick add and Settings may each use only the window, message and link functions their own features need, and a page in a window can no longer load plugins or frames, post forms or change its base address. As before, the windows load nothing from the internet and Google is reached through the app itself.

## 0.20.1 — 2026-12-15

### New

- **Usage statistics count the use of tasks**: that a task was created (and whether it is a subtask), completed, changed or deleted, and that the tasks panel was opened. Once a day the app also tells roughly how many tasks are open, none, 1 to 9 or 10 or more, and whether the side panel shows tasks or calendars. Never a title or the exact number. The privacy policy and the text in Settings list these too.

### Fixed

- **Tasks load reliably again**: with many people using the app, Google started refusing task requests in the early morning, because the app asked for every task every 5 minutes, in the calendar and in the widget. Now the tasks are read whole only when the app starts and once a day, then only what changed, once an hour, when you come back to the window after a while, and with Refresh. The desktop widget and the tray agenda take their tasks from the calendar window instead of asking Google. Changes you make still show at once.

## 0.20.0 — 2026-12-15

### New

- **A new style, Calm**: soft colors and the thin Jost font (Manrope in Ukrainian and Belarusian), with three palettes, yellow, scarlet and violet, each in a dark and a light version. Pick it in Settings (Appearance); the palette is chosen under the styles. The glass effect changes only the desktop widget in Calm: the calendar window keeps the background of the palette. A new install starts on Calm in yellow. After an update your style stays as it was, and a small card in the corner says once where to find Calm, with a button that opens the settings.
- **The week and the day look deeper, in every style**: events stand out like soft keys with a glow of their color, lift under the mouse and sink when pressed; the event you opened keeps a ring in its color. The past is dimmed: past days and today up to now sit under a quiet veil, and finished events go flat but stay easy to read. The current time line now glows like a lamp over today and shows the time next to the hours. Short events (under 45 minutes) show the title and, where there is room, the start time on one line. With "reduce motion" turned on in Windows nothing moves. In Paper and Monochrome only the time line glows, here and in the parts below.
- **The side panel and the toolbar match, in every style**: buttons are keys that lift under the mouse and sink when pressed, "Create" is lit in the accent and the chosen view stands out as a raised key, in the accent in Calm, Obsidian and Showcase, the mini month marks the week on screen as one strip with today as a lit chip, calendar dots glow in their color, and checkboxes in the event form press like small keys. The panel starts with the app's name and a badge with your plan: EMBER, the free one. The quick add field shows its key, N, and the dot before "Updated" goes out while the app is offline. In Calm the window has soft glows of the palette behind thin glass panels. When the toolbar is short of room, the period title gets smaller instead of being cut.
- **Dragging an event feels physical, in every style**: the event lifts off the week as you move it, slightly larger and tilted, with a glow of its color, and a dashed outline shows where it will land. The event shows its new time all the way. Let go and it springs softly into place. With "reduce motion" turned on in Windows it simply steps from slot to slot.
- **A new icon**: a lamp in the gap of a thin ring over a line of time, in yellow, for the installer, the Store, the taskbar and the sign-in screen. At small sizes it is drawn simpler, so the ring stays visible. In the tray the icon takes your palette while the style is Calm and stays yellow in the other styles; it changes as soon as you pick another style or palette.
- **Calendars and tasks in the side panel match the new look, in every style**: the switch between calendars and tasks is lit like the chosen view, a hidden calendar's name dims next to its ring, a task list's square glows in the accent while its tasks are shown, a task's round tick shrinks when pressed and lights up when the task is done, and "Completed" has an arrow that turns when it opens. Tasks in the week and the month stay light, with only a tick and a title. In Calm it all follows the design: thin text, a soft red for overdue days and questions, the editor's fields as rounded glass.
- **The event card and form wear the event's color, in every style**: the main button, links, ticked boxes, the field you type in and the chosen answer to an invitation glow in the color of the event, and picking another color in "More" recolors them at once. "Join" is the main button of a video call, "Edit" of any other event. A thin strip of the color tops the card (in Calm it glows), and the card rises in softly. In Calm the card and the form are frosted glass, the form opens in the middle over a blurred window, guests are chips and the color circles glow; the "Deleted" line at the bottom is glass too. A holiday from the country chosen in settings opens without buttons, since there is nothing to change in it.
- **An event over several days is one bar in the month**: an all-day event, or one of 24 hours and longer, runs across its days on one line, with its title at the start and again at the start of each week, instead of repeating the title in every day. The month also gets the new look, in every style: today's number as a pill lit in the accent, a dot in the calendar color before each timed event, and the event you opened keeps a ring in its color. The day and the month put the year next to the title in smaller type ("Tuesday, November 10", "November"), and today's head in the week and the day says "Today".
- **The schedule matches the month, in every style**: each event is a line with a dot in its calendar color, the time and the title, today's date is a pill lit in the accent, "Join" is lit like the other accent buttons, and the event you opened keeps a ring in its color.
- **Settings, the command menu and the other windows match, in every style**: Settings, Ctrl+K, search results, Free time, Shortcuts and the cards in the corner are built like the event card, and in Calm all but Settings are frosted glass like it; fields and switches look like the ones in the event form, section names are small capitals, the chosen command is lit in the accent, in Calm with a thin ring. Free time opens right under its button and leaves the calendar clear; it shows a row per day with the times in the green of free time, and Copy still gives the text for a messenger. The times "Find a time" suggests are rows in the same green. "Retry" and "Close" in messages are links, errors are red, and "nothing found" lines stand quietly in the middle.
- **Quiet sounds, if you want them**: a soft click when you pick up an event or a task, a faint tick as it passes each slot, a low thud when it lands, and a little switch sound when you tick off a task in the calendar window or switch the side panel between calendars and tasks. They are off by default: turn them on with the speaker button in the toolbar or in Settings (Appearance).
- **A compact desktop widget**: the button in its corner shrinks the widget to the clock, the next event with its countdown and Join, and how many tasks are due today or overdue; the same button brings the full widget back, and the widget remembers your choice. A widget near the bottom of the screen now grows upward, so it never slips off the screen.
- **The desktop widget in the new look, in every style**: in Calm it is glass with a soft glow of the palette, the clock glows like a lamp, events have glowing bars of their color. Join for the next meeting now sits under the countdown, so the title has the whole line.
- **The reminder window, the tray agenda and the quick add window in the new look, in every style**: all three look like the widget: glass in Calm, a plain panel in the other styles. The hard-to-miss alert wears the event's color, as the event card does: Join glows in it, Snooze and Dismiss are quiet buttons, and in Calm the title is larger. The tray agenda has the widget's event rows with their colored bars. The quick add window has the side panel's line with its sparkle and example, only larger, and its preview reads like the date line of the event card.
- **The Microsoft Store version says when an update is out**: a small card in the corner, as in the version from GitHub, with a button that opens the app's page in Microsoft Store, where you update. "Later" puts it away for a week. The app asks only the Store, once a day, and never updates itself.
- **Usage statistics count the look**: once a day the app tells which style, palette and theme are chosen, whether the quiet sounds are on and whether the desktop widget is full or compact. A change of style says which style it replaced, and the card about Calm says that it was shown and whether it was opened or closed. Nothing else is added. The privacy policy lists these too.

### Fixed

- **An event is no longer saved twice when you change the language or the time format**: if you picked another language, first day of the week or time format while an event was still being saved, it could appear in Google Calendar twice. The change now shows at once in every window without starting it over, so what is being saved is saved once, and an open form or a line you typed in the desktop widget stays as it was.
- **Saving again after the connection broke makes no second event**: if Google had created the event but its answer got lost, the next "Save" created it once more and sent guests a second invitation. Now it goes on with the same event and adds only what you changed since. The same goes for quick add when you press Enter again on the same line. After a move to another calendar a failed save can be repeated too: it used to end in an error every time, because the event had already moved.
- **A reminder that pops up while the screen is locked fits its window**: it no longer keeps an empty band at the bottom, and its buttons answer the first click once you are back. A second one that comes meanwhile fits too.
- **F10 no longer freezes the app**: after F10, or Alt pressed on its own, the windows stood still until the next key or click. Now nothing happens; Alt+Space, Alt+F4 and Shift+F10 work as before.
- **The first start no longer stops at an error**: a fresh install could open with "Something went wrong" until you pressed "Retry".
- **A setting changed quickly keeps your last choice**: if you turned week numbers or the second time zone on and at once off, the calendar could leave them on. The same could happen to calendar subscriptions and the holiday country, and two quick changes of the style or a font could lose one of them. Now the last click always counts. When the glass effect could not be changed, the settings window kept the new look although the switch went back; now both stay as they were.
- **The settings fall silent when you close them**: if you chose a reminder sound and closed the settings at once, the sound could start after they were gone, and your own file could play for up to 30 seconds. Now the sound you are trying out stops with the settings; a reminder still sounds as usual.
- **A meeting you declined in a team calendar you created leaves its time free**: the app took the owner of the calendar for the organizer who goes, so the hour stayed busy in Free time and another meeting at that time got the overlap warning. Now your answer in the guest list decides, whichever of your accounts comes first, and the meeting is struck through in the team calendar too. If your main calendar is hidden in the side panel, a team calendar on screen still tells your answer: such a meeting is free once you declined it, and busy while another of your accounts goes. A meeting you have not declined, or one without any of your accounts among the guests, takes its time as before.
- **Hidden holidays stay hidden**: they came back after a change of language, or when your first account was signed out or had to sign in again. Holidays you hid in an earlier version stay hidden too.
- **Month shows as many lines as fit**: in a low window the last line of a day, often the one that says how many more events there are, was cut or missing.
- **Windows contrast themes**: the switches in Settings can now be seen, every card, menu and small window has a clear edge, and the chosen view and the answer to an invitation stand out from the others. Calendar colors show on events, in the side panel and in the desktop widget, and a hidden calendar looks different from a shown one. The week has its hour lines, and the widget marks today and the days with events.
- **Letting go of an event no longer opens the form of a new one**: it could happen after Esc during a drag, or after pulling the bottom edge of an event. When another window, such as a reminder, comes to the front during a drag, the event or the task goes back to its place instead of sticking to the pointer.
- **A day you choose in the repeat stays chosen**: for an event moved away from its usual day, say from Wednesday to Tuesday, turning Wednesday on and Tuesday off in the repeat jumped back to Tuesday. Turning a day on and off again is no longer taken for a change either: in some series, for example ones made in other calendar apps, "This event" was then not offered and a set number of events was counted from the beginning.
- **"This and following" keeps the whole series**: if the connection broke at the wrong moment, the later events could disappear. Now the app asks Google what was saved. If it cannot find out, it says that events may show twice, and saving again puts that right. If a date of a repeating event cannot be read, the app says so and changes nothing, instead of starting a second series next to the old one; the event alone can still be changed or deleted.
- **Dates in your language**: in Belarusian the months, the days of the week, the length of a reminder and the holiday countries were in the language of Windows (the names of time zones still are). With Belarusian on an English Windows, the order of a date and the 12 hours were English too: 05/09/2026 and 2:05 PM instead of 09.05.2026 and 14:05. In Russian the month next to a day number in Month has the right form, and German and Bengali use the short month names that go with a date.
- **Long titles are cut at their end**: in Arabic a long Latin title lost its beginning instead, and so did an Arabic title in the other languages. The same goes for places, for names of calendars and guests, for the "Deleted" and "Moved" line, the buttons of a task and the commands of Ctrl+K. In Week and Day a cut title now ends in an ellipsis. In the tray agenda titles stand in one line, also next to a long time such as "10:00 am–10:30 am".
- **Headings in Arabic, Hindi and Bengali** are no longer spaced out letter by letter.
- **Keys do only what the event card offers**: E opened the edit form of an event you can only read, and Ctrl+D the form of a copy of a holiday, or of a copy you had no calendar to save in. Now they open the card.
- **Win+Space no longer picks a date**: with the calendar of a date field open, switching the keyboard language could choose the day under the cursor and close the calendar.
- **The event card keeps its shape**: "Join" no longer gets thinner in a low window, and a very long address after "Also in" wraps instead of running out of the card. The "Deleted" line no longer covers the buttons of a card in the corner.

## 0.19.3 — 2026-12-14

### New

- **Choose the first day of the week and 12 or 24 hours**: in Settings (Calendar), next to the language. Until you choose, both follow your region as before, and the "Automatic" option says what it gives. The week, the mini month and the Month view start on the day you pick; times in the week, events, the widget, the agenda and notifications follow the time format. The start and end times in the event form, the time of an all-day reminder and the hours of free time now show the same format and take a time typed either way: `21:05`, `2105`, `9:05 pm`, `9p`. Something that is not a time stays in the field, and the form is not saved until you correct it. The clock at the end of the field still opens a list of hours and minutes (and AM/PM), now in the same format. The arrow keys move the time by 5 minutes in the event form, with Shift by an hour.
- **Dates in forms follow your region and your first day of the week**: the start and end dates of an event, the end date of a repeat and a task's date show the date as your region writes it and take it typed the same way, for example `10/12/2026`, `10.12.26`, `10122026` or just `10/12`. Something that is not a date stays in the field, as with times. The calendar button at the end of the field opens a month that starts on the first day you chose in Settings, with a "Today" button (or the T key); the arrow keys move the date by a day, with Shift by a week.

### Fixed

- **The card of an event with many guests no longer flickers**: when the card was as high as the window, it jumped between the middle of the window and its place next to the event on every frame, and you could hardly see it. Now it stays still, also with a long description or many attachments. A long guest list scrolls inside the card, so the buttons under it are easy to reach.
- **A meeting you declined no longer counts as an overlap**: it used to get the red edge and warning sign when it fell at the same time as an event of your other account, and the other event got them too. Now a declined meeting is left out of overlaps, the same as an event marked "free". A meeting you answered "maybe" or haven't answered yet still counts.
- **A meeting you declined is struck through** in Day, Week, Month and Schedule, so you can tell it from the ones you are going to. It used to look like any other event. A meeting two of your accounts are invited to is struck through only once you declined it in both; until then its card names the account that has not declined. If the calendar shows a colleague's copy of a meeting you declined, the card names your account that declined it, unless the colleague declined it too. A screen reader says "Declined" before the title.
- **A meeting you declined leaves its time free in Free time**: it used to block its time, so the text you copy for a messenger left that time out. "Maybe" and unanswered invitations still count as busy. A meeting two of your accounts are invited to counts as busy, and as an overlap, while at least one of them has not declined it and does not have it marked "free"; the travel time set in that account counts too, the calendar shows it, and the event card names that account next to it. A copy of your meeting in a colleague's calendar no longer takes time by itself: your answer decides. A copy in another calendar of your own in the same account, without you on its guest list, still takes time, as before.
- **Screen readers name both hours in Free time**: the second field had no name at all. Now they are read as the start and the end time.
- **"In Google" opens the event in the right account**: with several Google accounts signed in to your browser, the button in the event card opened Google Calendar in the browser's default account, which may not have the event. Now it opens in the account the event comes from, as Join and attachments do.

## 0.19.2 — 2026-12-09

### New

- **"Copy the sign-in link"** while the app waits for you to finish signing in: if the sign-in page did not open or opened somewhere you can't see, copy the link and paste it into any browser on this computer to go on. This also works when Windows could not open a browser at all. Once the sign-in ends, the app takes the link off the clipboard again, unless you copied something else since.
- **The version from GitHub updates itself**: if you installed Calm Calendar with the `.exe` or `.msi` file from GitHub, it now checks once a day whether a new version is out and offers it in a small card in the corner of the main window, or under the sign-in card on the sign-in screen. "Update and restart" installs it in a few seconds (if Windows asks for permission, allow it; if you refuse, the app reopens and says why the update wasn't installed), "Later" hides the card until the next version. If an update fails to download or install, the usage statistics count it, like other failed operations. The privacy policy now links GitHub's privacy statement, since GitHub sees these requests, and names installing an update among those operations. An install made before this version has to be updated by hand once. The version from Microsoft Store keeps updating through the Store and never asks GitHub.
- **Install from a terminal**: `winget install 9N5HZ8P1QRMW` installs the Microsoft Store version. The website shows the command under the download buttons, and the README in its install steps.

### Changed

- **Signing in without calendar access explains what to do**: if you leave the calendar boxes unticked on the Google page, the app no longer shows just an error line. It quotes the two boxes to tick as Google words them in your language (the others are optional, "Select all" works too) and shows a "Try again" button that opens the sign-in again; the cross closes it.
- **Crashes of the Store version are easier to fix**: the package sent to Microsoft Store now comes with the app's debug symbols, which should help us see where in the code the app failed in the crash reports Windows already sends to Microsoft. The app itself and what it sends stay the same.
- **The proxy set in Windows is used**: if you set a proxy by hand in Windows settings (Network & internet → Proxy), Calm Calendar now goes through it, like your browser, for signing in, your calendars, subscriptions, updates and usage statistics. Before, it ignored that setting. A proxy set separately for each protocol works too. A SOCKS proxy is not supported: with only SOCKS set, the app connects directly, as before. A calendar served on this computer (`localhost`) is reached directly, unless the list of addresses that skip the proxy has `<-loopback>`. A proxy that asks for a user name and password is not supported yet: with it, the app can't connect at all, while before it connected directly. If the app stops reaching Google after the update, check that proxy setting. A change of it takes effect without restarting the app: for subscriptions and usage statistics with the next request, for Google once its open connection closes, at the latest after 90 seconds without requests. `<local>` in the list of addresses that skip the proxy is not understood yet.
- **Certificates trusted by Windows are trusted by the app**: Calm Calendar now checks the security certificates of Google, subscriptions, GitHub and the usage statistics server against the certificates Windows trusts, like your browser, instead of a list built into the app. A network at work or an antivirus that inspects secure connections with its own certificate installed in Windows no longer breaks signing in.
- **Updated app framework**: Calm Calendar now runs on Tauri 2.13, the latest version of the framework it is built on. It brings fixes for Windows, among them a rare crash while typing through an input method (IME) and a rare freeze of the app.

### Fixed

- **The sign-in button stays uncovered in a small window**: on the sign-in screen the usage statistics notice now stands under the sign-in card instead of in the corner, where it could cover the button.
- **The keyboard focus comes back after signing in**: when you cancel a sign-in or it ends, the focus returns to the button that started it, instead of the top of the window, also after "Try again" on the screen about the calendar boxes. Closing that screen with its cross puts the focus on the button that comes back.
- **Google Drive attachments open in the event's account**: with several Google accounts signed in to the browser, a Docs, Sheets, Slides or Drive file attached to an event now opens in the account the event comes from, like "Join" for Google Meet, instead of the browser's first account, also when the link was copied while another account was open.
- **The `.msi` installs into Program Files after the `.exe`**: if Calm Calendar was installed with the `.exe` before, the `.msi` used to go into that install's folder, by default in your own user folder, out of reach for the other people of the computer. An `.msi` already installed there stays there. Uninstalling the `.exe` now also removes the record of its folder from the registry. With both installed, uninstalling the `.exe` no longer turns off starting with Windows for the `.msi` copy or deletes the settings they share, and starting with Windows opens the copy you started last, not the `.exe` one you installed first. If you tick "Delete the application data" there, a message says the data were kept for the `.msi` copy. The data are deleted as asked when the `.msi` copy is no longer there, also when another person of the computer removed it, and starting with Windows set by version 0.19.1 or earlier for the `.exe` copy goes away with it.
- **Usage statistics counted right before you quit are kept**: Exit in the tray menu now waits up to two seconds for the statistics to be written, so what happened just before is no longer lost.
- **Usage statistics count changes and deletions more exactly**: pressing "Save" in an event without changing anything is no longer counted as a change, since nothing goes to Google. Deleting a meeting is counted also when its copy in another of your accounts could not be deleted.

## 0.19.1 — 2026-12-07

### Changed

- **New license**: Calm Calendar moves from the MIT license to PolyForm Shield 1.0.0. You may still use, change and build the code for any purpose except providing a product that competes with it or with another product the author makes with this code, for example a free copy in an app store. Versions up to 0.19.0 were released under MIT.
- **A click on a reminder notification opens the calendar on the day of the event** while Calm Calendar is running, also when the main window is hidden in the tray. "Join" in the notification works as before.
- **Usage statistics count a few more actions**: whether the main window was used that day, when your events loaded in the app for the first time, whether the app is set to start with Windows and whether Windows started it, when an event is changed or deleted, and when a reminder notification is clicked. Nothing from the events themselves is sent. The privacy policy lists these too.

## 0.19.0 — 2026-12-06

### New

- **Telegram channel**: we post new versions and short tips there, and you can write to us too. "Open the channel" in Settings → Help takes you to it, and so does the "Telegram" link at the bottom of every page of the website.

### Changed

- **A notice about what usage statistics send now**: if usage statistics are on, a card in the corner of the main window says once what they send from this version, with "OK" and "Turn off". Until you answer, statistics that were on stay on and already send what the card describes; if the app was updated from a version without them, nothing is sent until then.
- **A last message when usage statistics are turned off**: turning them off sends one last message that they were turned off, and where (Settings, the notice after an update or the sign-in screen). Nothing is sent after it. If the setting cannot be saved, statistics stop anyway until you close the app, and Settings and the notice say the setting was not saved.
- **Failures are easier to trace**: the log file now records which part of the app started a failed action, which makes problems reported to support quicker to find.
- **Usage statistics tell more about what went wrong**: a failed operation also sends why the connection or the system refused it, from a fixed list (such as "server address not found", "certificate not accepted" or a Windows error code), and the place in the app's code it came from. The same error is usually sent at most once every 3 hours with the number of times it happened that day, and the server keeps one record of it a day. Failures of saving the settings, keeping the sign-in in Windows Credential Manager, opening the browser for sign-in, opening the logs folder, playing the reminder sound, the keyboard shortcut, starting with Windows, calendars subscribed by link and notifications are counted too. A failed action the window did not handle now counts as a crash of the window too, and a crash, like an error, is sent at most once every 3 hours with the number of times it happened that day. The text of an error is still never sent.
- **The statistics texts are complete**: the text under "Send anonymous usage statistics" (Settings → Help), the line on the sign-in screen and the line on the first-start card now also say that the app sends the codes of failed operations and the place in the code where something failed or crashed, never the text of an error, and that turning it off sends one last message.
- **Privacy policy: usage statistics**: the policy describes the causes and places of errors, the daily count of an error and the last message after turning statistics off.

## 0.18.0 — 2026-12-05

### New

- **Tasks in the desktop widget and the tray agenda**: the widget shows the tasks due today and the overdue ones under your events, the tray agenda shows the tasks of today, with the overdue ones, and of tomorrow. Tick a task to complete it, or click it to open it in the calendar.
- **Subtasks**: open a task in the task panel to add a subtask to it, to put it under the task above, or to take a subtask out to the list. Before, subtasks made in Google could only be ticked, edited and deleted.
- **Remind even in Do not disturb**: a checkbox under the reminder in the form of a timed event. While Windows keeps notifications quiet, the reminders of a marked event open the hard-to-miss alert with its sound. A bell next to the event title in the week, day and schedule views and a line in its card show that the event is marked. With notifications turned off, only the alert a minute before the start opens, where the alert setting allows it. The mark is saved with the event in Google, so it works on every computer with Calm Calendar. For a meeting that two of your accounts are invited to, the checkbox marks the event in both, and a mark set in either one shows (a copy in a calendar you can only read keeps its own).

### Changed

- **Do not disturb means quiet**: while Windows "Do not disturb" is on, or a presentation or a full-screen game is running, reminders make no sound and the hard-to-miss alert does not open: it goes silently to the notification center with the other reminders (with notifications turned off, it does not come at all). This now also holds during a focus session of Windows 11 and with "Windows sound" chosen.
- **A note about reminders on the day of an all-day event**: when an all-day event has no reminder in the app, the form now says that reminders on the day itself set on the Google website are not shown. Google does not give them to other apps, so Calm Calendar does not notify them, and choosing a reminder in the form replaces them.
- **Privacy policy: optional permissions**: the policy now says that each time you sign in, Google's sign-in page again offers the optional permissions you have not granted. Before, it said only that the app asks for them again when you use the feature that needs them.

### Fixed

- The quick add window notices a sign-in and an added account at once. Before, once it had been opened, it did not notice them until the app was restarted: opened before the sign-in, it went on asking to sign in.
- The tray agenda notices a sign-in and an added account at once. Before, once it had been opened, it did not notice them until the app was restarted: opened before the sign-in, it went on asking to sign in, and an account added later did not show.
- A meeting that two of your accounts are invited to is shown once in the desktop widget and the tray agenda, as in the calendar. Before, it was there twice.
- A meeting that two of your accounts are invited to reminds you once, and the hard-to-miss alert shows it once. Before, each account reminded of it. When the two invitations ask for different reminder times, you are reminded at each of them.
- Join opens a Google Meet call in the Google account of the event. Before, the browser opened it in its first signed-in Google account, which could be another one.
- A task you have just ticked or changed no longer jumps back for a moment, and a task you have just added no longer disappears until the next update, when the tasks are read again before Google has answered.
- Signing out of one account no longer empties the task panel and the tasks in the calendar until the next update: the tasks of your other accounts stay.
- A repeating meeting that two of your accounts are invited to no longer shows and reminds twice after "This and following" is saved from a later event. From such an event the form now saves only that event and says why; the whole series still changes from its first event.
- When saving, moving or deleting an event fails, the bar above the calendar keeps saying why until your next action or until you close it, or until a failed delete goes through on a later try. Before, the calendar read again right after the failure and the message disappeared at once.
- Search finds a meeting that two of your accounts are invited to once, as the calendar shows it, and its form shows and changes the Do not disturb mark of both copies (except a copy in a calendar you can only read). Before, search found it twice.
- "This and following" deleted from a later occurrence of your meeting with guests now sends them Google's email, as deleting the whole series does. Before, Google told only guests outside Google Calendar.
- Deleting "This and following" on a series that was already ended earlier on another device no longer makes it longer again: the deleted occurrences no longer come back and guests get no email.
- Deleting an event that Google has already removed (on another device, or by a try whose answer did not arrive) no longer says "Couldn't delete the event".
- Deleting a meeting that two of your accounts are invited to deletes it in both. If one of them organizes the meeting, it is cancelled for everyone and the guests get Google's email; an account that is only invited removes it from its calendar. "This and following" applies to the series in each account. Before, only the copy on screen was deleted, and the meeting came back from the other account at the next update. The event you delete goes as before; another copy in someone else's calendar shared with your other account stays, and so does a copy in a calendar hidden in the app or one that did not load.
- Signing out of an account, or the expired sign-in of your last account with tasks, no longer shows "Couldn't save the task" when Google then refuses a change of a task of that account.
- When the sign-in of an account expires, or a task is deleted or completed on another device, the task open for editing closes. Before, it stayed, and after you signed in again it opened by itself.
- A reminder of an all-day event now says which day it is for: "Tomorrow · All day" or "In 2 days · All day". Before, it counted hours from midnight, so a reminder the day before at 9:00 said "In 15 h".
- Search finds the upcoming events of a word that is in many events, such as the name of a weekly meeting. Before, it found only the 50 earliest matches in each calendar, starting two years back, so the upcoming ones were often left out. With too many matches it now says so.
- When Google kept refusing an account that the app still counted as signed in, the main window, the desktop widget, the tray agenda and the quick add window reloaded their calendars over and over without a pause, and the main window resent a pending delete the same way. Each window now tries once. The calendars load again with each window's usual refresh, when you sign in or out, or after a restart; the delete goes again when you sign in or out or after a restart.
- Signing in again to an account that already counted as signed in reads its tasks again at once. Before, they waited for the next refresh, up to 5 minutes.
- Moving an event to another calendar of the same account saves. Before, Google refused it with error 411 and the event stayed where it was.

## 0.17.0 — 2026-12-02

### New

- **Reminder in the event form**: choose when to be reminded right where you create or edit an event: at the start, 5, 10 or 30 minutes, an hour or a day before, or your own time. An event can have up to five reminders. An all-day event is reminded the day before or earlier, at the time you pick. The reminders are saved in Google Calendar, so your phone and the website follow them too. Before, the time could only be set in Google.
- **Reminder sound**: choose what you hear with a reminder in Settings → Reminders: no sound, the Windows sound, one of three sounds that come with the app (Chime, Bell, Marimba) or your own WAV or MP3 file. The sound plays with event notifications and with the hard-to-miss alert, which was silent before. Picking a sound plays it, so you can compare them.

### Changed

- **Event notifications play a sound**: notifications now play the reminder sound, which is the Windows sound unless you choose another. Before, a notification for an event without a video call was silent. To keep notifications silent, choose "No sound" in Settings → Reminders.
- **Usage statistics show where a sign-in stops**: besides "sign-in started", "succeeded" and "failed", the app now reports how far a sign-in got: the Google page opened in the browser, the page was opened again, the sign-in came back from Google to the app. Nothing else is added: no account, no error text. The privacy policy lists these steps.
- **Usage statistics report failures**: when loading or saving events and tasks, uploading a file to Drive or choosing a reminder sound fails, the app sends only codes: which operation failed, the kind of error (such as no connection) and the status and reason codes from Google's answer. The text of the error is never sent, and the same failure is reported at most once a day. The privacy policy describes it.
- **Usage statistics report crashes**: when the app crashes or one of its windows hits an error it did not handle, it sends only where that happened in the code: the file and line in the source code of the app or of a library it uses, or the error type, the window and positions in the app's script files. The text of the error is never sent, and the same crash goes once a day with the number of times it happened. The privacy policy describes it.

### Fixed

- The log no longer keeps the full address of a Google request that failed for lack of a network. The address held the calendar's id, which is often your email address.
- Changing the language in Settings no longer jumps back to the Appearance section.
- If the app's own notification of a reminder could not be shown, the plain one that replaced it was silent even with the Windows sound chosen. It now plays the Windows sound.
- Two settings changed at almost the same moment are now both kept; before, one of them could be lost.
- Starting a new sign-in while another one waits for the browser now stops the waiting one, and "Open the sign-in page again" and "Cancel" work for the new one. Before, when the first sign-in ended, these buttons stopped working for the second.

## 0.16.0 — 2026-12-01

### New

- **Anonymous usage statistics**: the app now tells us how it is used, so we can see how many people get through the Google sign-in and keep using the app. It sends a random number for the install, the app version, the language, the Windows version, the country and a few events such as "started", "sign-in failed" or "event created". Nothing from your calendar or account is sent, and the IP address is not stored. It is on by default; turn it off in Settings → Help → "Send anonymous usage statistics", or right on the sign-in screen. If you update from an earlier version, nothing is sent until you answer a short notice in the app. The privacy policy describes it in full.

## 0.15.0 — 2026-11-29

### New

- **Google Tasks in the side panel**: two icons under the mini month switch the panel between calendars and tasks. Tasks of every account, by list: tick one to complete it, add a new one, click a task to change its title, notes and day, or delete it. Completed tasks fold under their list, where you can bring one back, delete one or clear them all. Needs the new optional permission for Google Tasks.
- **Tasks on their day**: a task with a date shows in the all-day row of Week and Day, in Month and in Schedule. Tick it right there, or click it to open it in the side panel. The checkbox next to a task list hides its tasks from the calendar.
- **Drag a task into the calendar**: drop a task on a day to give it that day, or on a time in Week or Day to block an hour for it. The hour becomes an event with the task's name, and the task stays in its list until you tick it.
- **Attach a file from your computer**: "Upload from computer" in the event form puts the file into your Google Drive and attaches it to the event. If the event has guests, saving asks whether they may view the file. A file you remove or never save with an event goes to the Drive trash. Needs the new optional permission for Google Drive, which lets the app see only the files it uploaded.
- **Find a time for a meeting**: add guests to an event and each one shows whether they are busy at that time. "Find a time" lists the nearest times when everyone is free; click one to move the event there. Needs the new optional permission to check availability; Google tells only when people are busy, not what their events are.
- **Permissions one by one**: the Google sign-in page now shows a separate checkbox for each permission. Only the two calendar ones are needed. Tasks, files in Google Drive and guests' availability are optional: leave any of them unticked and the rest of the app works; "Give access" next to the feature asks for it later.

## 0.14.2 — 2026-11-27

### Fixed

- Quick add understands an hour right after the day when the title starts like a unit of time: "tomorrow 9 hockey", "fri 18 theatre", «завтра 9 чай с Олей», «завтра о 9 гра». Before, such an event became all-day with the number left in the title.
- An event with a time zone Windows doesn't know (one newer than the system's time zone data) now opens and is shown in its calendar's time zone. Before, its card did not open.
- Month view in languages whose week starts on Sunday: an event over several days shows its title again at the start of each week row. Before, the title showed again on Monday, in the middle of the row.
- A screen reader tells apart the lists of a custom repeat rule: "Repeat", "Repeat period" and "Monthly on". Before, all three were called "Repeat".
- "Start with Windows" turned on while the app ran as administrator now starts it only for you. Before, it started the app for everyone who signs in to the computer.
- The translations in all 13 languages were checked. Wrong and inconsistent words are corrected: the Schedule view and "Does not repeat" now carry Google Calendar's own names in German, French, Portuguese and Arabic, Chinese says 活动 for an event everywhere, event colors are named as in Google Calendar in every language (in Russian, "Помидор" instead of "Томат"), and Quit in the tray menu no longer reads as Close in Hindi and Bengali. Phrases that broke around a time or a date are fixed, and texts that assumed the user is a man are neutral in Russian, Ukrainian and Belarusian.
- The first section of Settings is called "Appearance" in English instead of "Look".

## 0.14.1 — 2026-11-23

### Fixed

- "Free time" and the list of keyboard shortcuts have their margins back: since 0.13.0 their content was pressed against the edges of the window, and "Free time" was half empty.

## 0.14.0 — 2026-11-23

### New

- **What's new**: a link under the app version in Settings opens what changed in your version, on a new page of the website with the notes of every version.

### Fixed

- With the side panel open, the buttons at the top right no longer run off the edge: the search and the view tabs now fold by the width of the calendar itself, not of the whole window.
- In a narrow window the side panel pulled out over the calendar is no longer see-through with the glass effect or the Obsidian style.

## 0.13.0 — 2026-11-23

### New

- **Write to us**: Settings → Help has a form for a suggestion, a problem or a question. It opens a ready letter in your mail app, with the app version added, so you see everything before sending; "Copy the text" is there for a web mailbox.
- **Hide the side panel**: a button at the start of the toolbar hides the panel with the mini month and the calendar list, so the calendar takes the whole window. The choice is remembered. While the panel is hidden, "+" on the toolbar creates an event and N brings the panel back for quick add.
- **A rating in Microsoft Store**: in the Store version, after two weeks of use a small card in the corner asks once to rate the app. "Rate in Store" opens the Store's own dialog, "Not now" closes the card, and it does not come back either way.

### Changed

- **Settings in sections**: the list of sections is on the left (Look, Calendar, Reminders, Quick access, Help) and the options of the chosen one on the right, so nothing has to be scrolled through. The window is wider and lower.
- **The app version** is shown in Settings, under the list of sections.
- **A narrow window** no longer cuts the toolbar or the dates in its title: the four views become one menu, and in the narrowest window the side panel folds away and opens over the calendar by its button.
- **The event card opens next to its event** instead of the middle of the window, and the calendar around it stays visible. The form for editing still opens in the middle.
- **Quick add** starts the title with a capital letter: "tomorrow 7pm dinner with Ola" becomes "Dinner with Ola". Names and words like "iPhone" stay as you typed them.

## 0.12.4 — 2026-11-19

### Fixed

- Tray agenda: a long 12-hour time like "10:00 AM–10:30 AM" no longer runs into the event title.

## 0.12.3 — 2026-11-16

### Fixed

- **Event card**: when the buttons do not fit in one row, they move to a second row instead of scrolling the card sideways.

## 0.12.2 — 2026-11-16

### Fixed

- **Editing an event** sends Google only the fields you changed, so a new title saved from an open form no longer brings back an old time that was changed in Google meanwhile.
- **The event form** no longer saves the old date or time when a field was cleared, and does not accept a date that does not exist or a time skipped by the switch to summer time: it asks to check the date and time. Changing a field while "This event / This and following" is shown hides the question, so the form is checked again.
- **Quick add** with a time the clock does not have ("25:30") asks to check the time instead of creating an all-day event.
- **Calendar subscriptions (.ics)**: an impossible date like 30 February is skipped instead of moving to March; a failed download no longer writes the private link to the log.
- **Event descriptions**: text in angle brackets like "a < b > c" is shown as typed.
- **Signing out**: calendars and events of a signed-out account no longer come back when a slow response arrives after sign-out.
- **Paging through weeks**: a late error from a week you already left no longer covers the week on screen or starts a needless retry.
- **Widget and tray agenda**: the list of upcoming events and the dots on the month no longer fall back to older data when two refreshes finish out of order.
- **Event form**: closing the form while it saves and opening another event no longer closes the new form; an error of the earlier save shows in the bar above the calendar.
- **Quick changes**: changing an event's color or video meeting and then dragging it right away no longer puts the old color back; dragging and Ctrl+K changes now send only the fields they change.
- **Recurring meetings in two accounts**: opening the same invitation in one account and then in another no longer fills the form with the repeat rule of the first copy.
- **Search**: results of the previous text no longer show under a new one while the next search waits, and Enter no longer opens an event from them.

## 0.12.1 — 2026-11-16

### Fixed

- **Clock changes and time zones**: events keep their dates and times around the switch to and from summer time — on the day of the change they stand in the right rows, moving or editing one keeps its length, and all-day events no longer lose a day. After Windows changes its time zone the calendar shows the right day and time format without a restart.
- **Recurring Google events**: "This and following" splits a series in the right place when the series uses another time zone, extra dates or a week starting on Sunday, and a biweekly series keeps its rhythm after the split.
- **Calendar subscriptions (.ics)**: repeating events follow the calendar's own time zone, yearly events on a fixed day of the month show in every year, and long series show their later dates instead of stopping early.
- **Quick add** picks the next real date for "29 February" and no longer accepts a date that does not exist.

## 0.12.0 — 2026-11-16

### New

- **What else Calm Calendar can do**: after the first sign-in a small card in the corner turns on the desktop widget, starting with Windows and the hard-to-miss alert for calls right there, and tells about quick add from any app and today's agenda in the tray. It does not take the focus and shows once; Ctrl+K → "What Calm Calendar can do" brings it back.
- **Undo**: after moving or deleting an event a line at the bottom says "Moved: …" or "Deleted: …" with Undo (or Ctrl+Z). It stays while the mouse is on it. A deleted event leaves the screen at once and is deleted in Google when the line closes, so Undo brings it back untouched and guests get no emails.

### Changed

- **Sign out** next to an account shows only when the mouse or the focus is on that account.
- **Settings in groups**: Look, Calendar, Reminders, Quick access and Help. The desktop widget, keeping it on top and starting with Windows can now be changed in Settings too, not only in the tray menu.
- **A calmer toolbar**: the theme button is gone (the theme is in Settings and in Ctrl+K: "Theme: Dark"), Ctrl+K also finds "Free time". The search field has a magnifier and in a narrower window folds into it, so the buttons and the date keep their room.
- **Free time** with nothing free says why and offers "Show the next days"; Copy is off when there is nothing to copy.
- **No more cut-off dates and countdowns**: the period title in the toolbar keeps its full length (the search field gets narrower first), and the widget shortens the event title, never "in 11 min".
- **Past events are paler** in Day, Week, Month and Schedule, so what comes next stands out.
- **Schedule**: a call link in the place shows as "Zoom", "Microsoft Teams" and so on instead of a long address, and from 15 minutes before a call its row has Join.
- **The event form is shorter**: time zone, travel time, color and attachments are under "More" (it opens by itself when the event uses one of them). The description moved up, right after the place, with the hint "Agenda, links, notes". Save and Cancel stay at the bottom of the form, also in a low window.
- **Delete** works with one click; there is no "Click again to delete" any more, Undo takes its place. A recurring event still asks "This event" or "This and following".
- **Signing in**: while the app waits for the browser, "Open the sign-in page again" brings back a lost or closed Google tab, and "Cancel" stops waiting at once instead of after five minutes.

## 0.11.0 — 2026-11-13

### New

- **Ukrainian and Belarusian**: the interface, the tray menu and quick add now speak Українська and Беларуская (Settings → Language, or it follows Windows). Quick add tells Russian, Ukrainian and Belarusian phrases apart by their letters, so "заўтра 19:00 кава" works with any interface language.

## 0.10.0 — 2026-11-11

### New

- **Calendar subscriptions**: add a calendar by its .ics link in Settings — a class schedule, sports fixtures, a calendar from Outlook. It is shown in its own group, read only, also in the widget and offline.
- **Location on the map**: click the location in the event card to open it in Google Maps.

## 0.9.1 — 2026-11-11

### Changed

- Settings open in a window of their own: drag it by its header anywhere on the screen, also outside the calendar.
- The country list of Holidays in Settings is in alphabetical order; the country of Windows is no longer put first.

### Fixed

- The circle around today's date in the month view and the mini calendar is now centered on the number.

## 0.9.0 — 2026-11-10

### New

- **Styles**: besides the classic look there are four new ones in Settings → Style: Paper (warm paper, serif headings), Obsidian (glass with a champagne accent), Showcase (floating panels, solid event colors) and Monochrome (black and white, monospaced digits, one signal color). Each has a light and a dark version and follows the Theme setting; the widget and the tray agenda follow the style.
- **Fonts**: pick the font for headings and numbers and the font for text, or keep the style's own. Inter, Manrope, Onest, Geist, Geist Mono, Unbounded and Cormorant Garamond are built into the app and work offline; Segoe UI is the Windows font.

## 0.8.0 — 2026-11-10

### New

- **Quick add from anywhere**: press Ctrl+Alt+Space in any app, type "fri 18 call with Ola", Enter. Works even when the calendar is in the tray. The shortcut can be changed or turned off in Settings; if another app already uses it, the next free one is taken.
- **Events without the mouse**: ↓ or ↑ picks an event, the arrows move to the nearest event on screen, Enter opens it, E edits, Ctrl+D duplicates, Delete asks in the card and Enter deletes.
- **Command menu on an event**: choose an event and press Ctrl+K to move it to tomorrow, an hour later, add Google Meet or change its color ("tomato").
- **All keyboard shortcuts in one list**: press ? (or "Keyboard shortcuts" in the Ctrl+K menu).

### Changed

- The hint under quick add says that a click on it also creates the event.

## 0.7.1 — 2026-11-10

### Fixed

- **Quick add**: click the preview to create the event (Enter still works).
- **Quick add** understands a phrase in another language than the interface: "занятие спортом в 12:00" works with the English interface.
- **Quick add** in Russian: a day of the month alone, "14-го", "14 числа" or ", 14" at the end.

## 0.7.0 — 2026-11-10

### New

- **Add Google Meet**: a switch in the event form creates a video call when the event is saved.
- **Duplicate** an event from its card, then change what differs.
- **Event colors**: give one event its own color, one of the 11 colors of Google Calendar.
- **Answer invitations** from the event card: yes, no or maybe.
- The sidebar shows **when the calendar was last updated** from Google.
- **Attachments**: see the Google Drive files of an event in its card, and attach one by pasting its link.
- **Command menu** on Ctrl+K: go to a date written in words, create an event, search or switch the view without the mouse.

### Changed

- When Google does not answer, the app tries again by itself, and the error banner has a **Retry** button.

## 0.6.0 — 2026-11-10

### New

- **Schedule view** (key A): four weeks as a list by day.
- **Week numbers** in the mini calendar, the Month view and the week title (Settings).
- **Holidays** of 75 countries in the calendar, the widget and the tray agenda (Settings). No new Google permissions are needed.
- **Free time**: the gaps between your events in working hours as text for a messenger, with Copy (clock button in the toolbar).
- **Guests**: invite people by email from the event form, see who is going; Google emails them the invitation, changes and cancellation.
- **Travel time** before an event: a field in the form, a hatched strip in the calendar, counted as busy.
- A meeting that two of your accounts are invited to is shown once, and its card says where else it is.
- **Log** for support: Settings → "Open log folder". It has no event titles, passwords or full email addresses.

### Changed

- "Sign out" next to an account asks a second time.
- The toolbar fits the smallest window size.
- If a window fails to draw, it offers to restart instead of showing a blank page.

### Fixed

- Settings could not be scrolled in a low window, so the last options were out of reach.

## 0.5.0 — 2026-11-09

### New

- **Several Google accounts in one window.** Calendars are grouped by account, each with "Sign out"; "Add account" at the bottom of the sidebar. Events that overlap an event of another account are marked red. Your existing sign-in moves over by itself.
- **Recurring events**: create them with presets or your own rule (interval, weekdays, "2nd Tuesday", an end date or a number of times); edit or delete "this event" or "this and following".
- **Time zones**: a time zone field in the event form with "your time" below it, and an optional second time zone column in Week and Day. Events keep their Google time zone when edited or dragged.

## 0.4.0 — 2026-11-09

### New

- **Join button** for Google Meet, Zoom, Teams and other video calls: in the event card, the widget and the reminder notification.
- **Hard-to-miss alert** (optional): a small window over everything a minute before a meeting, with Join, Snooze 5 min and Dismiss.
- **Tray agenda**: today's and tomorrow's events on a left click of the tray icon.

## 0.3.0 — 2026-11-08

### New

- The interface and quick add in nine more languages: Spanish, French, Portuguese, German, Japanese, Chinese (Simplified), Hindi, Arabic (right to left) and Bengali.

## 0.2.0 — 2026-11-08

The first public version.

- Google Calendar in a Windows app: day, week and month views, create, edit, move and delete events, drag to change the time, search.
- Quick add from one line in English and Russian.
- Desktop widget with a clock, a countdown, the month and the next events.
- Reminders as Windows notifications, a tray icon, start with Windows.
- Light and dark themes and a glass effect.
- Works offline from the last loaded data.
- English and Russian interface; the language follows Windows.
- A package for the Microsoft Store.
