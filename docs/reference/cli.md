# CLI and Action reference

## Commands

| Command | What it does |
|---|---|
| `evershield check [address] [options]` | Opens your running app in the installed Chrome or Edge and finds data that arrives without being shown. No config needed |
| `evershield login <name> [address]` | Opens a window to sign in as an account; `check` then looks at the app as that account. Saved in `.evershield/<name>/` on this computer |
| `evershield demo [--fixed] [--no-browser] [--format <text\|json>]` | Runs all three layers on a built-in app whose paywall is only CSS. No config needed. `--fixed` runs the same app after the fixes |
| `evershield init [--force]` | Detects the framework and writes `evershield.config.json` and a GitHub workflow |
| `evershield scan <dir\|app> [options]` | Layer 1: scans a built web directory or an app package (`.apk`, `.aab`, `.ipa`, Electron `.asar`, npm `.tgz`) |
| `evershield recon <dir\|app> [--rea] [--rea-bin <path>]` | What reverse-engineering tools recover from a build. `--rea` checks each finding against REA's own output |
| `evershield audit [options]` | Layer 2: calls configured endpoints as each identity and compares responses (needs config `audit`) |
| `evershield surface [options]` | Layer 3: the engine behind `check`, on exactly the pages and identities in config `surface` |
| `evershield mcp` | MCP server over stdio. Tools: `evershield_check`, `evershield_scan`, `evershield_recon`, `evershield_audit`, `evershield_surface`, `evershield_explain_rule` |
| `evershield --version` | Prints the version |
| `evershield --help` | Shows help |

## Options for check

| Option | Default | Meaning |
|---|---|---|
| `address` | the config's `baseUrl`, else the first app found on the usual ports | An address on this computer: `3000`, `localhost:3000/report` or a full URL. `localhost`, `127.*`, `[::1]`, `*.localhost` and `*.test` only |
| `--as <name,name>` | every saved sign-in, or a visitor | Accounts to compare, least access first. A name is an identity from the config, a saved sign-in, or `visitor` |
| `--page <path>` | follow links | Check this page only; repeat for more |
| `--pages <number>` | `10` | Follow links up to this many pages (1 to 200) |
| `--start <command>` | | Start the app with this command, wait for the address, stop it afterwards |
| `--html <file>` | | Also write a report with pictures. Contains real data from the app |

The browser is the first of: `EVERSHIELD_CHROMIUM_PATH`, an installed Chrome,
Edge, Chromium or Brave, or one that Playwright or Puppeteer downloaded.

## Options for check, scan, audit and surface

| Option | Default | Meaning |
|---|---|---|
| `--format <text\|json\|sarif>` | `text` | Output format |
| `--output <file>` | stdout | Write the report to a file; stdout gets a one-line summary |
| `--config <file>` | `./evershield.config.json` if present | Config file |
| `--fail-on <severity\|none>` | `high` | Fail on findings at this severity or worse (`critical`, `high`, `medium`, `low`, `info`, `none`) |
| `--min-confidence <level>` | `medium` | Findings below this confidence never fail the build (`high`, `medium`, `low`) |
| `--adapter <nextjs\|plain>` | detect | `scan` only: force an adapter |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Nothing blocking |
| `1` | Findings at or above the gate (default: severity ≥ high **and** confidence ≥ medium) |
| `2` | Usage or runtime error. For `check`, also when the accounts saw the same pages, so nothing was compared |

## Finding format

```
✖ [critical/high] Stripe secret key shipped in assets/main.js
   severity/confidence, then what and where
```

`✖` marks a finding that fails the gate, `•` one that does not. Matched
values are never printed in full.

## GitHub Action

`uses: inviy/evershield@v0.8.0`

Name a full version. `@v0` still runs `scan` and `audit`, but it predates
`command: check`.

| Input | Required | Meaning |
|---|---|---|
| `command` | no | `scan` (default, the built files), `check` (the running app, in the runner's Chrome) or `audit` (listed endpoints, needs an `audit` section in the config) |
| `start` | no | For `check`: command that starts the app, for example `npm start` |
| `url` | no | For `check`: address the started app answers on (default `http://localhost:3000`) |
| `path` | for `scan` | Built artifact directory to scan (for example `dist` or `.next`). Ignored otherwise |
| `version` | no | evershield npm version to run |
| `fail-on` | no | Same as `--fail-on` |
| `min-confidence` | no | Same as `--min-confidence` |
| `config` | no | Path to `evershield.config.json`. Empty means `./evershield.config.json` if present |
| `adapter` | no | Same as `--adapter`, `scan` only. Empty means detect |
| `sarif-file` | no | Where to write the SARIF report |
| `upload-sarif` | no | Upload the SARIF report to GitHub code scanning (needs `security-events: write`). Category `evershield` for `scan`, `evershield-check` and `evershield-audit` for the others |

| Output | Meaning |
|---|---|
| `exit-code` | evershield exit code (0, 1 or 2) |
| `sarif-file` | Path of the SARIF report, when one was written |

## Related reference

- [Rules](../rules.md): every rule, with the reasoning behind its severity and confidence
- [Configuration](../configuration.md): every config key
