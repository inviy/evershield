<p align="center">
  <img src="docs/assets/banner.png" alt="evershield scans API responses, rendered pages and bundles" width="100%" />
</p>

# evershield

**Your paywall is probably just CSS.** evershield opens your app, compares
what each plan's users receive with what they are shown, and tells you when a
free user is holding your Pro data. One command, no dependencies, nothing
leaves your computer.

```bash
npx evershield check
```

[![npm](https://img.shields.io/npm/v/evershield)](https://www.npmjs.com/package/evershield)
[![license](https://img.shields.io/github/license/inviy/evershield)](LICENSE)
[![false positives](https://img.shields.io/badge/false%20positives-0%20on%2052%20real%20builds-brightgreen)](docs/corpus.md)

[한국어](README.ko.md)

## Why I built it

A side project of mine had a "Pro only" metric. Free users saw it blurred,
with a lock icon on top. It looked locked. Then I opened DevTools: the real
number was in every free user's JSON, and in the DOM under the blur.

Nothing about it looked like a leak to the tools I had. No secret scanner
flags a number. Lint was clean, the tests passed, the UI did what it was
told. The bug was that the server sent the data and the client decided not
to show it.

## The problem

This is how many paid tiers get built, by hand or by an AI coding agent:
the API returns the full object, and the client blurs, hides or locks what
the plan does not include. It is one DevTools tab away, and agent tools
that reverse engineer web apps now read it automatically.

| What it looks like | What the free user actually has |
|---|---|
| Pro numbers blurred, lock icon on the card | the numbers, in the DOM |
| "Upgrade to see" in place of a chart | the chart data, in the API response |
| a clean production build | a billing key in the bundle, the source in a `.map` |

## Try it on your app

Start your app the way you always do, then:

```bash
npx evershield check
```

That is the whole setup. It finds the app on your computer, opens its pages
in the Chrome or Edge you already have, and reports data that arrives without
being shown. To compare what a free and a paid account receive, sign in once
as each, in a window that opens for you:

```bash
npx evershield login free
npx evershield login pro
npx evershield check
```

```
/report
  ✖ free already receives data only pro is shown
      GET /api/report
        burstiness  0.4419  (blurred on the page)
        advice      Cut the second paragraph and lead with numbers.
      Checked by changing these values: pro's page changed, free's did not.
      Fix: Decide on the server who is asking and leave these fields out of the response for free. …

/lessons
  ✖ free receives all 12 items of a list and the page shows 3; pro sees the rest
      …
/account
  ✓ held back from free on the server: invoices[].total

✓ nothing to report on /

2 leaks on 2 pages. 6 responses read, 13 page loads replayed with changed values.
```

No app at hand? `npx evershield demo` runs everything on a small built-in app
whose paywall is only CSS, and `demo --fixed` on the same app repaired.

## How it can be sure

Matching text on the page against text in a response is guesswork: a 3 in one
and a 3 in the other may have nothing to do with each other, and a value can
be drawn as a bar with no text at all. So evershield does not stop at reading.
It records each page, loads it again from the recording with a value changed,
and watches whose page moves:

- it changes Pro's page and not free's, and free holds the value: **a leak**
- it changes both: shared data, fine
- it changes the text behind a blur: the blur covers something real
- it changes nothing behind the blur: a stand-in, which is the right way to
  do it, and is not reported

The recording answers the page's API calls, so the experiments never reach
your API and never write anything.

Measured on [40 small test apps](docs/accuracy.md), 20 that leak in ways real
apps do and 20 that only look like it: all 20 found, none of the others
accused. The previous release, 0.7.1, found 4 and accused 6. They are our own
test apps, so read that as "these cases are covered", not as a promise.

## What else it does

| What it looks at | Command | Catches |
|---|---|---|
| **The running app** | `check` | paid values in a free account's responses, lists cut short in the browser, real text behind a blur, credentials in JSON |
| **The build** | `scan` | keys, internal URLs and source maps in a bundle, app package or npm tarball |
| **API contracts** | `audit` | fields you declared a plan must not receive, on endpoints you list |

`surface` is the engine behind `check`, for exactly the pages and accounts in
your config. Every finding names the response path, DOM selector or file, says
how sure it is, and says how to fix it. Matched secrets are never printed in
full. `--html report.html` adds pictures: the page as that user sees it, and
the same page with the blur lifted.

## Who it is for

- **Useful if** you ship a web app with free and paid plans, especially one
  built fast or with an AI coding agent, and you want to know before your
  users do. `scan` alone is also a pre-publish gate for npm packages
  (`npm pack && npx evershield scan *.tgz`).
- **Not for** finding vulnerabilities in apps you do not own (the command line
  only opens addresses on your own computer), replacing a pentest, or
  replacing a secret scanner on your repository history. Tools that scan a
  public address for exposed keys, open database rules and missing headers
  are plentiful; this one looks at what happens after sign-in.

## Limits, honestly

- `check` sees what a page loads when it opens. Data fetched after a click,
  over a WebSocket or inside a cross-origin frame is not looked at.
- Without a second account it can show what is behind a blur, but not whether
  a value that is missing from the page belongs to the paid plan. It lists
  those as things to look at and does not fail on them.
- Data embedded in the document (`__NEXT_DATA__`, React Server Components) is
  compared by reading, not by experiment, so those findings say medium
  confidence.
- `scan` overlaps with gitleaks and trufflehog, which can also scan a build
  directory; run both.
- Pre-release, one maintainer. Issues and false-positive reports are the most
  useful contribution right now.

## On every pull request

```bash
npx evershield init              # writes evershield.config.json and a GitHub workflow
npm run build
npx evershield scan ./dist       # ./.next for Next.js; exit 0 means nothing blocking
```

New to it? [Your first evershield run](docs/tutorial.md) takes about ten
minutes, from the demo to a passing check on your own app.

## Guides

| I want to | Guide |
|---|---|
| pin down which fields a plan must never receive | [Audit API responses](docs/how-to/audit-api-responses.md) |
| compare what a free and a paid account receive | [Find data your app sends without showing](docs/how-to/find-cosmetic-paywalls.md) |
| check a build or `.apk`/`.ipa`/`.asar` for keys and source maps | [Scan the build](docs/how-to/scan-the-build.md) |
| see what a reverse-engineering tool gets from my app | [Check what reverse engineers get](docs/how-to/check-what-reverse-engineers-get.md) |
| run it on every pull request | [Run in CI](docs/how-to/run-in-ci.md) |
| let Claude Code, Cursor or Codex run it while coding | [Use from a coding agent](docs/how-to/use-with-coding-agents.md) |
| silence a known-safe match | [Allowlist a finding](docs/how-to/allowlist-a-finding.md) |

Reference: [CLI and Action](docs/reference/cli.md) · [rules](docs/rules.md) ·
[configuration](docs/configuration.md). All docs: [docs/](docs/README.md).

## Measured on real code

The rules for builds are measured separately. Every change to them runs against a [false-positive corpus](docs/corpus.md): 42
pinned npm packages that ship to browsers (React, Vue, Firebase, Supabase,
Auth0, Sentry, Stripe.js, PostHog, three.js, pdf.js and more) plus 10 default
apps from Next.js, Vite, SvelteKit, Astro and Expo (Hermes bytecode)
generators, built as deployed. **False positives at the default gate: 0**
across 8,886 files and 175 MiB.
The one blocking finding is a true positive (a development build with an
inline source map). The first run found 8 false positives, all in
auth0-spa-js; fixing them is how the rules got here.

## Tested against REA

[experiments/rea](experiments/rea/README.md) points
[REA](https://github.com/morluto/rea) at a deliberately leaky app and at the
same app fixed with evershield. REA recovered all five leaks from the leaky
build (a secret key, an internal address, source via source maps, blurred
Pro data in the DOM, Pro fields in a free response); evershield flagged all
five; after the fix REA recovered none and evershield reported nothing.
evershield does not hide your app from REA. It makes sure there is nothing
in it worth taking, and `evershield recon --rea` checks that against REA
itself on every build.

## Principles

- **Defensive only.** It opens apps on your own computer, or the ones named in
  your project's config.
- **Local only.** Nothing leaves your machine. No telemetry.
- **Evidence first.** Every finding has a location and a confidence. Noise is
  a bug.
- **Framework agnostic.** Files and HTTP responses, whatever produced them.
- **CI first.** Stable exit codes, JSON and SARIF output.

Background: [design document](docs/design.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: see
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
