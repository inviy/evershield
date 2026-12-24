# Your first evershield run

This walks you from nothing to a passing check on your own project. You will
see a finding, read it, and make it go away. Plan on about ten minutes.

You need Node.js and a web project that builds to a directory (`dist/`,
`.next/`, ...).

## 1. See what a finding looks like

```bash
npx evershield demo
```

This runs all three layers on a built-in app whose paywall only blurs. Each
line reads `[severity/confidence] what, where`. A `✖` means the line would
fail a build; a `•` means it would not.

Now run the fixed version and notice it reports nothing:

```bash
npx evershield demo --fixed
```

## 2. Check your own app

Start your app, and in a second terminal, in the project folder:

```bash
npx evershield check
```

It opens the app in your browser's engine, without a window, and lists what
arrives without being shown. If your app has plans, sign in once as each and
run it again; that comparison finds the most:

```bash
npx evershield login free
npx evershield login pro
npx evershield check
```

More on reading the result: [Find data your app sends without showing](how-to/find-cosmetic-paywalls.md).

## 3. Add evershield to your project

In your project root:

```bash
npx evershield init
```

It detects your framework and build directory and writes
`evershield.config.json` and `.github/workflows/evershield.yml`. Nothing
existing is overwritten.

## 4. Scan your build

Build as you normally do, then scan the output:

```bash
npm run build
npx evershield scan ./dist        # use ./.next for Next.js
```

Check the exit code:

```bash
echo $?
```

`0` means nothing blocking. `1` means at least one `✖` line.

## 5. Deal with a finding

For each `✖` line, do one of two things:

- **It is a real leak.** Fix it at the source (move the key server-side, turn
  off production source maps, ...), rebuild and scan again.
- **It is known to be safe.** Add an ignore entry with a reason, as shown in
  [Allowlist a finding](how-to/allowlist-a-finding.md). evershield refuses
  an ignore without a reason.

Repeat until the scan exits `0`.

## 6. Pin down what each plan may receive

`check` finds what leaks today. To state which fields a plan must never
receive, and fail the build when one slips in, go on to
[Audit what each plan receives from your API](how-to/audit-api-responses.md),
and to run `check` itself on every pull request, see
[Run evershield in CI](how-to/run-in-ci.md).

## What you did

You ran the demo, set up a config and workflow, scanned your own build and
got it to exit `0`. The workflow from step 2 now runs that scan on every pull
request.
