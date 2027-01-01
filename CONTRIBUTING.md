# Contributing

Calm Calendar is made by one person. The code is source available under [PolyForm Shield 1.0.0](LICENSE): you may use, change and build it for anything except a product that competes with it. The name, the icon and the screenshots are not covered, see [NOTICE](NOTICE).

## Report a bug or suggest an idea

[Open an issue](https://github.com/Guck111/calm-calendar/issues/new/choose). Do not attach calendar data, sign-in links, subscription URLs or logs. Issues are public.

No GitHub account, or something you would rather not post in public? In the app, use Settings → Help → Write to us: it opens an email to support@calmcalendar.co.uk.

Security problems are reported privately, not in an issue: see [SECURITY.md](SECURITY.md).

## What the labels of a bug mean

All known bugs are in the [issues](https://github.com/Guck111/calm-calendar/issues?q=is%3Aissue+is%3Aopen+label%3Abug), including those found in our own reviews and tests. Only security problems are kept private until the fix is out.

- `priority: showstopper`: no release goes out with it. If it is already out, a separate release with the fix follows as soon as it is ready.
- `priority: high`: fixed before the next release.
- `priority: medium`: fixed when the fix is simple, otherwise later.
- `priority: low`: a trifle, or something very rare with no data at risk. It stays open, and a report from you raises it.
- `found by us`: found in a review or a test, nobody has reported it.
- `not confirmed`: a suspicion, not checked yet.

The status of an issue says how far it is: `Backlog` is known, `Todo` comes next, `In progress` and `In review` are being fixed.

The priority comes from two things: how bad it is (lost data first, then what reaches other people) and how many things have to go wrong at once for it to happen.

## Build and test

- [Building on Windows](README.md#building-on-windows)
- [Running the interface in a browser with mock data](README.md#ui-development-in-the-browser)
- [Checks](README.md#checks): run `npm run check:push` before a push.

## Send a change

- Open an issue before you write code. There is no written agreement about contributed code yet, and a large change also needs to be talked over first.
- `main` takes changes only through pull requests with [green checks](README.md#releases).
- Write code comments, test names and commit messages in English. A change of behaviour comes with a test that fails without it.

Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).
