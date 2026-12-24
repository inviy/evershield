# Run evershield in CI

## Fastest path

Run this in your project root:

```bash
npx evershield init
```

It detects the framework (Next.js, Vite, Astro, SvelteKit, Nuxt, CRA), the
build directory and package manager, and writes `evershield.config.json` and
`.github/workflows/evershield.yml`. Existing files are left alone unless you
pass `--force`.

## Write the workflow yourself

The GitHub Action scans your build and uploads the result to the Security
tab as code-scanning alerts:

```yaml
# .github/workflows/evershield.yml
name: evershield
on: [pull_request, push]
permissions:
  contents: read
  security-events: write   # for the SARIF upload
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run build      # produce dist/ or .next/
      - uses: inviy/evershield@v0.8.0
        with:
          path: ./dist
```

## Check the running app in CI

`command: check` starts your built app, opens it in the runner's Chrome and
stops it again:

```yaml
      - run: npm ci && npm run build
      - uses: inviy/evershield@v0.8.0
        with:
          command: check
          start: npm start
          url: http://localhost:3000
        env:
          EVERSHIELD_FREE_SESSION: ${{ secrets.EVERSHIELD_FREE_SESSION }}
          EVERSHIELD_PRO_SESSION: ${{ secrets.EVERSHIELD_PRO_SESSION }}
```

Sign-ins saved by `evershield login` stay on your computer. In CI, give the
accounts through the environment and name them in `evershield.config.json`:

```json
{
  "surface": {
    "baseUrl": "http://localhost:3000",
    "tiers": ["free", "pro"],
    "identities": {
      "free": { "cookies": { "session": "${EVERSHIELD_FREE_SESSION}" } },
      "pro":  { "cookies": { "session": "${EVERSHIELD_PRO_SESSION}" } }
    },
    "pages": [{ "path": "/report" }]
  }
}
```

Without accounts it checks as a visitor. If the accounts turn out to see the
same pages, a session has probably run out, and the command exits 2 instead of
passing.

Any other CI works the same way, on a machine with Chrome:

```bash
npx evershield check --start "npm start" http://localhost:3000
```

## Also audit API responses in CI

`command: audit` calls the endpoints you list, against a deployed preview or
staging API, with the tokens from repository secrets:

```yaml
      - uses: inviy/evershield@v0.8.0
        with:
          command: audit
        env:
          EVERSHIELD_FREE_TOKEN: ${{ secrets.EVERSHIELD_FREE_TOKEN }}
          EVERSHIELD_PRO_TOKEN: ${{ secrets.EVERSHIELD_PRO_TOKEN }}
```

The `audit` section of `evershield.config.json` decides which URL is called
(see [Audit API responses](audit-api-responses.md)). Results of `check` and
`audit` are uploaded under their own code-scanning categories,
`evershield-check` and `evershield-audit`.

## Exit codes

The Action step fails when evershield exits 1 (blocking findings) or 2 (error),
after the SARIF upload. All inputs are listed in the
[Action reference](../reference/cli.md#github-action).
