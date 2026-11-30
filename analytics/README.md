# Calm Calendar statistics

A Cloudflare Worker with a D1 database that counts how the app is used: how many installs reach a working Google sign-in and how many keep using the app. It is a separate npm package; nothing here is part of the app build.

- `POST /v1/events` takes a batch `{ installId, events: [{ name, at, version, lang, os, pkg, props }] }` from the app. Names, props and their values are checked against the list in `src/events.ts`; anything else is dropped. The IP address is never read or stored, only the two-letter country code that Cloudflare adds to the request.
- `GET /dashboard` is the page with the numbers, in Russian; `/dashboard?lang=en` is the same page in English. The codes kept in the database (`app_started`, `sign_in_failed: timeout`, `store`, `PL`) are shown as names in the page language; the texts are in `src/texts.ts`, and a test fails when an event of `src/events.ts` has no name there. It sits behind Cloudflare Access and also checks the Access token itself, so it answers 403 until `TEAM_DOMAIN` and `POLICY_AUD` are set in `wrangler.jsonc`.
- A cron trigger deletes events older than 13 months once a day.

## What is stored

One row per event: the random install id, the event name, its time and UTC day, the app version, the interface language, the Windows version, the package type (`store` or `installer`), the country code and the allowed props (for example `{"kind":"timeout"}` for a failed sign-in). No account, no email, no event titles, no IP address.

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
4. `npx wrangler deploy` creates the DNS record and the certificate for `stats.calmcalendar.co.uk`.
5. In Zero Trust > Access controls > Applications add a self-hosted application for `stats.calmcalendar.co.uk` with the path `dashboard` and an Allow policy for the owner's email.
6. Put the team domain (`https://<team>.cloudflareaccess.com`) and the application's AUD tag into `vars` in `wrangler.jsonc`, then `npx wrangler deploy` again.
7. Check: `https://stats.calmcalendar.co.uk/dashboard` in a private window asks to sign in; `curl -i https://stats.calmcalendar.co.uk/dashboard` does not return the page; `curl -i -X POST https://stats.calmcalendar.co.uk/v1/events -H "content-type: application/json" -d "{}"` answers 400 from the Worker (`{"error":"bad_request"}`), not a block page or a redirect. The Access application must cover only the path `dashboard`: if it covers the whole host, the apps cannot post.

A later change of the schema is a new file in `migrations/` and step 3 again.

## Deleting one install's records

The privacy policy promises to delete the records of an install when its owner sends us the identifier from their `telemetry.json`:

```
npx wrangler d1 execute calm-calendar-stats --remote --command "DELETE FROM events WHERE install_id = '<identifier>'"
```
