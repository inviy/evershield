# Find data your app sends without showing

Use this when your app has plans, roles or a login, and you want to know
whether an account receives more than it is shown: a blurred number that is
real, a chart's data behind "Upgrade to see", a list of 20 with 3 on screen.

You need Node.js 22.12 or newer and Chrome, Edge or Chromium. Nothing else is
installed.

## 1. Check the running app

Start your app, then, in the project folder:

```bash
npx evershield check
```

It looks for the app on the usual development ports, opens the front page as a
signed-out visitor and follows links for up to 10 pages. Give an address if
you have several apps, or want to start somewhere else:

```bash
npx evershield check http://localhost:3000/report
npx evershield check 3000 --page /report --page /pricing
```

This already finds real values behind a blur. It cannot tell whether a value
that is *missing* from the page is paid data. For that it needs two accounts.

## 2. Sign in once per account

```bash
npx evershield login free
npx evershield login pro
```

Each command opens a window with an empty browser profile. Sign in there as
you always do, including with Google or a magic link, then close the window or
press Enter in the terminal. evershield is not attached to that window and
does not see what you type.

The profile is saved in `.evershield/<name>/` in your project. The folder tells
git to ignore it. It holds a signed-in session, so treat it like a password:
use test accounts, and delete the folder when you are done with it.

## 3. Compare

```bash
npx evershield check
```

With two saved sign-ins it compares them, least access first. Names it does
not know need an order: `--as customer,partner`. With one sign-in it compares
that account with a visitor.

| Line | Meaning |
|---|---|
| `✖ free already receives data only pro is shown` | The response carries it, Pro's page shows it, free's does not. Leave it out on the server |
| `✖ free receives all 12 items of a list and the page shows 3` | The cut happens in the browser. Cut it on the server |
| `✖ real values sit behind a blur` | The blurred text follows a value from a response. Render a stand-in |
| `✖ text only pro is shown is in free's page` | Server-rendered or stored, then hidden |
| `• …` | Worth a look, does not fail |
| `✓ held back from free on the server` | The boundary works for these fields |
| `✓ … is a stand-in, not data` | The blur covers text written in your code |
| `Nothing was compared` | Both accounts saw the same pages. Name one that differs, or sign in again |

Add `--html report.html` for a report with pictures: the page as that account
sees it, next to the same page with the blur lifted. It contains real data
from your app.

## What it does to your app

Each page is loaded once per account, like a person opening it. Everything
after that is replayed from a recording of the page's API calls: they are not
sent again, and nothing is written. Links that look like they sign out, delete
or download are not followed. The command line only opens addresses on your
own computer.

## A deployed app, or exact pages

Name the app in `evershield.config.json`. The address alone is enough:

```json
{ "surface": { "baseUrl": "https://staging.example.com" } }
```

`evershield check` with no address then opens that. To fix the pages, accounts
and what each account must never receive, see
[surface configuration](../configuration.md#surface-layer-3).

See also: [surface rules](../rules.md#layer-3-surface),
[how accurate it is](../accuracy.md), [run it in CI](run-in-ci.md).
