---
paths:
  - "src/shared/api/**"
  - "src/model/**"
  - "src/widget/**"
  - "e2e/live/**"
---

# Events and Google

Every line comes from a bug that reached a review or a release.

## Reading
- Only the main window reads calendars, events and tasks from Google. A new view asks it for a date range; it does not get a loader of its own. Reads of events go through `readJoined`, which makes one request of overlapping periods.
- After a change, read again only the calendars it may have altered. Google limits requests per user per minute: count the requests of a new action with 10 calendars.
- A late answer, or an older saved one, must not replace a newer one. A failed read keeps what was on screen, with every event a write removed or added since, rollbacks and splits included.
- "Could not read" is never "empty": a network error, a rate limit or a locked Windows credential store is not a sign-out and not an empty list.

## Writing
- Two writes of one event, or of one task, must not run at the same time: every write of an existing one goes through `write-queue.ts` (only the main window writes events, the small ones ask it: `add-through-main.ts`; for tasks each window has its own queue), a day of a series in one queue with its series. What a write reads first is read inside the queue; a write inside it must not queue for the same event again.
- A quick change sends only the changed fields. A new `EventDraft` field needs its line in `BODY_FIELDS` (`event-save.ts`), otherwise it is silently not sent.
- An answer can be lost after Google applied the change. A repeated save must be safe: no second event, no second email to guests, no lost answers.
- A write of several requests: decide what the user sees if it stops after each one, app quit included.
- Decide `sendUpdates` on purpose for every write: who gets an email and why.

## Series and guests
- Before the code, write a table of cases: what the user did, what Google held, what must be there afterwards. Include a moved day, a cancelled day, a day with its own guests, a series ended by count, an all-day series, a clock change.
- Google may have changed while the form was open. Saving a guest list keeps the answers given and the guests added or removed there meanwhile.
- An answer to one day belongs to that day, not to the series.
- A series moved to another time gets new ids for its days: do not save or delete by an old id.
- Check Google's behavior in its documentation (developers.google.com/workspace/calendar/api) and name the page. A mock only repeats our own assumption; what Google really stores is checked in `e2e/live`, which runs only on the user's command.
