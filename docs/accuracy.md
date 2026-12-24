# How accurate is `evershield check`?

Two measurements: small apps built to leak or to look like it, and real sites
that should produce nothing. Both can be repeated.

## Test apps

[`src/surface/scenarios.ts`](../src/surface/scenarios.ts) holds 40 small apps
with a free and a Pro plan. Twenty leak, each in one way that real apps leak.
Twenty do not, and each has something that a simpler check would trip over.
`pnpm test` runs all of them in Chrome on every pull request.

| | Compared as free and Pro | As a signed-out visitor only |
|---|---|---|
| Leaking apps found | 20 of 20, each by the right field | 5 of the 5 that show it to a visitor |
| Harmless apps accused | 0 of 20 | 0 of 35 (the 20, plus the 15 that need a second account) |

The previous release (0.7.1, `evershield surface`, same apps, same accounts)
found 4 of 20 and accused 6 of 20.

**What the leaking apps do:** blur a value; receive it and never draw it;
send one small number that also appears elsewhere on the page; draw it as a
chart with no text; cut a list short in the browser; lay a frosted
panel over text; send the address of a paid file; embed the data as
`__NEXT_DATA__` or as props of a client component; send it over GraphQL; put
every article's body in a list endpoint; blur server-rendered text; keep it in
`localStorage`; blur inside a web component; use transparent text; change the
request address on every load; send a quiz's answer key; fill a blurred form
field; poll the endpoint; render per account and hide with `display: none`.

**What the harmless ones do:** hold the value back on the server; send `null`
or a mask; blur made-up numbers; fade sections in from a blur; use a glass
header; use gradient or outlined headings; load translations as JSON; mark menu
entries by plan; show initials to one plan and the full name to the other; run
a live feed, a marquee or a slowly sharpening text; print one number two ways;
receive a field nobody's page uses; show a clock and random numbers; keep tabs,
menus and dialogs closed; give Pro its own endpoint; cut the list on the
server; page a list the same way for everyone; put a cookie notice over a
blurred page.

These apps were written together with the tool, by the same people. They show
that the cases above are covered and stay covered. They are not a sample of
the web, and "20 of 20" is not a detection rate you should expect in general.

## Real sites

Seven sites (Next.js and Astro, 54 pages) built for production, opened as a
visitor and as two accounts on the same plan: 162 page loads, no findings.
None of them has a paywall that leaks, so any finding would have been wrong.

The first run was not clean. It raised two false alarms: a heading painted
with a gradient, whose text colour is transparent, and the second copy of a
marquee, which sits outside its frame. Both are fixed and are now among the
test apps.

## What it does not see

- Data that arrives after a click, over a WebSocket or an event stream, or
  inside a cross-origin frame.
- Pages that only open after a form is filled in.
- A second account that has nothing to show: if the Pro account's report is
  empty, there is nothing to compare.
- Values that decide what a page renders (plan names, credits, feature
  switches), ids and dates are left out on purpose.
- When a page looks different on every load, the experiments are skipped and
  findings rest on reading, with medium confidence.

Found a wrong or missing result? Please
[open an issue](https://github.com/inviy/evershield/issues) with the smallest
page that shows it. It becomes test app 41.
