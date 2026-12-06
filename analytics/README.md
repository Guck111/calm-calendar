# Calm Calendar statistics

A Cloudflare Worker with a D1 database that counts how the app is used: how many installs reach a working Google sign-in and how many keep using the app. It is a separate npm package; nothing here is part of the app build.

- `POST /v1/events` takes a batch `{ installId, events: [{ name, at, version, lang, os, pkg, props }] }` from the app. The batch must be signed: the header `x-calm-signature` is the HMAC-SHA256 of the body, in hex, under the key built into the official app (`src/signature.ts`). Anything else gets 401 before the database is touched. Names, props and their values are checked against the list in `src/events.ts`; anything else is dropped. The IP address is never read or stored, only the two-letter country code that Cloudflare adds to the request.
- `GET /dashboard` is the page with the numbers, in Russian; `/dashboard?lang=en` is the same page in English. The codes kept in the database (`app_started`, `sign_in_failed: timeout`, `store`, `PL`) are shown as names in the page language; the texts are in `src/texts.ts`, and a test fails when an event of `src/events.ts` has no name there. It sits behind Cloudflare Access and also checks the Access token itself, so it answers 403 until `TEAM_DOMAIN` and `POLICY_AUD` are set in `wrangler.jsonc`.
- Daily limits (`src/limits.ts`) stand behind the signature: 300 events an install, 12,500 events and 2,000 installs a UTC day. Above a limit no event is written, only a mark that the day had a batch refused (once a day), so the free plan of D1 (100,000 written rows a day) cannot be used up: an event writes four rows (the table, its unique key and the indexes `events_day_name` and `events_name_day`) and its batch up to three counters, 87,500 rows at the ceiling even with one event a batch (`test/limits.test.ts` counts the indexes from the migrations). Deleting a row is written too, so this holds while the daily clean-up deletes little: after 13 months at the ceiling it would delete about as many events a day as come in, and the two together would go over the plan (D1 then refuses queries until 00:00 UTC, with no bill); the dashboard shows how much of the limits is used. An install over its share has its batch dropped; a full day answers 429, and the apps keep their events and try again later. Events left out of a signed batch that fits the limits are counted by the check they failed (`src/rejections.ts`, the `rejections` table) and count against the limits like kept ones.
- One view of the dashboard reads the whole `events` table twice (`COHORTS` and `UPDATES` in `src/queries.ts` need the history) and the last 30 days for the rest. D1 counts every row a query reads, and the free plan allows 5 million rows read a day: far away at today's volume, but at the ceiling of the limits (about 6 million rows after 13 months) one view is already over it. Do not add another query that reads the whole table. The daily digest reads the 30 days before for crashes and the week before for errors, once a day.
- A cron trigger deletes events and the counts of left-out events older than 13 months once a day, and the counters of the limits older than yesterday.
- A second trigger every 10 minutes sends the urgent alerts (`src/alerts.ts`, in Russian, through `src/notify.ts`, the same channel as the digest): a crash not seen in the 30 days before, an error that reached a second install over today and yesterday and had not reached two in the 30 days before, a known error today on 3 installs or more and on three times its daily installs of the week before, and failed sign-ins on 3 installs in 6 hours with none signed in (closing the Google page, declining there and leaving calendar access unticked are the person's choice and do not count; the 6 hours go by `at`, the time on the computer). A crash or an error is told apart by what stays the same across releases: a panic by its file without the line, a window error by its type and window without the frames of a bundle, an error by its `op`, `kind`, `status` and `reason` without the place and cause. So a new crash of the same type in the same window, or a panic in a file that had one, within 30 days counts as known and is not mailed; the mail says so, and the dashboard shows every crash. Each problem is told once, a rising error and broken sign-in once a UTC day; a message that was not sent is tried again on the next check, and one whose mark could not be written after it went is sent again. What was seen is kept in the `signatures` table (crashes, and errors once on two installs; forgotten after 30 days unseen) and what was told in `alerts` (two days), so a check reads only the events of the last week for crashes, two days for errors, today and the week before only for an error already on 3 installs today, and six hours of sign-ins. It reads them through the index `events_name_day` (name, then day), so what a check costs in D1 rows does not grow with the events of other names. It does grow with errors: while a known error is on 3 installs today and not rising, every check reads the errors of the week again, about 144 times a day. By an estimate (not measured) the 5 million rows read a day of the free plan last up to about 3,000 errors a day; every check writes what it read to the Worker's log (`statistics: the alert check read N rows`), so watch that line as the users grow. Without the mail binding or the address the check reads nothing.
- The daily trigger mails the digest of the day before (`src/digest.ts`, in Russian): crashes first seen that day or the day before (a crash goes out with the next start, often the next day, so a crash of the day before may come a second time; a crash is told apart as in the urgent alerts, so a new release does not make it new), errors on two installs or more (an error by what failed and why, without the line of our code) and on at least twice their daily installs of the week before, what the server left out, daily limits used to 80% or more and how many turned statistics off. Totals only, no install id; a quiet day sends nothing. It goes through Cloudflare Email Sending (the `EMAIL` binding) from `stats@calmcalendar.co.uk` to the `DIGEST_TO` secret; without either nothing is sent, and a refused mail does not stop the clean-up, and a failed clean-up does not stop the mail.

## What is stored

One row per event: the random install id, the event name, its time and UTC day, the app version, the interface language, the Windows version, the package type (`store` or `installer`), the country code and the allowed props (for example `{"kind":"timeout"}` for a failed sign-in). No account, no email, no event titles, no IP address.

Per UTC day and reason: how many events the server left out, and a mark for a day that had a whole batch refused. No install id.

## Commands

```
npm ci
npm test            # vitest inside the Workers runtime (workerd), with a local D1
npm run typecheck
npm run dev         # local Worker with a local D1
```

## Deploying

Done once by the owner of the Cloudflare account; the sign-in happens in the browser, no API tokens are kept in the repo.

1. `npx wrangler login`
2. `npx wrangler d1 create calm-calendar-stats --jurisdiction eu` and put the printed `database_id` into `wrangler.jsonc`.
3. `npx wrangler d1 migrations apply calm-calendar-stats --remote`
4. The signing key: make a long random string, save it as the repository secret `CALM_STATS_KEY` on GitHub (the release build bakes it into the app) and give the same string to the Worker with `npx wrangler secret put STATS_KEY`. Without the secret the Worker accepts nothing; a build without the key sends nothing.
5. `npx wrangler deploy` creates the DNS record and the certificate for `stats.calmcalendar.co.uk`.
6. In Zero Trust > Access controls > Applications add a self-hosted application for `stats.calmcalendar.co.uk` with the path `dashboard` and an Allow policy for the owner's email.
7. Put the team domain (`https://<team>.cloudflareaccess.com`) and the application's AUD tag into `vars` in `wrangler.jsonc`, then `npx wrangler deploy` again.
8. The daily digest: in the dashboard, Compute > Email Service > Email Sending > Onboard Domain for `calmcalendar.co.uk` (it adds records on the `cf-bounce` subdomain and `_dmarc` only if there is none), and verify the address that gets the digest; the free plan sends only to verified addresses. Do not turn on Email Routing: it needs Cloudflare's MX records, and the mail at Zoho would stop. Then `npx wrangler secret put DIGEST_TO` with that address. The urgent alerts go there too.
9. Check: `https://stats.calmcalendar.co.uk/dashboard` in a private window asks to sign in; `curl -i https://stats.calmcalendar.co.uk/dashboard` does not return the page; `curl -i -X POST https://stats.calmcalendar.co.uk/v1/events -H "content-type: application/json" -d "{}"` answers 401 from the Worker (`{"error":"unsigned"}`), not a block page or a redirect. The Access application must cover only the path `dashboard`: if it covers the whole host, the apps cannot post.

A later change of the schema is a new file in `migrations/` and step 3 again, before `npx wrangler deploy`. A Worker that meets a table it does not find fails where it uses it: without `rejections` (0003) the dashboard and the digest fail; without `signatures` and `alerts` (0004) every check of the urgent alerts fails; without either the daily clean-up, one batch that deletes from all of them, is rolled back, so old events are not deleted. Migration `0004_alerts.sql` also fills `signatures` with the crashes and errors of the last 30 days, so the first check after the deploy does not mail what was already seen.

The server goes first. A release of the app that sends new names or values (an event, an `op`, a status, a cause) goes to the Store only after the Worker that knows them is deployed: an older Worker answers 200 but leaves such events out or drops their new values, and the app deletes what was answered, so they are lost. The order of a release: the migrations (step 3), `npx wrangler deploy`, the check of step 9, then the app.

If the key leaks (the dashboard shows a limit reached without a crowd of real users): make a new key, put it into both places and release the app. The Worker then takes only the new versions; the made-up rows can be deleted by their day, country or version.

## Deleting one install's records

The privacy policy promises to delete the records of an install when its owner sends us the identifier from their `telemetry.json`:

```
npx wrangler d1 execute calm-calendar-stats --remote --command "DELETE FROM events WHERE install_id = '<identifier>'"
```
