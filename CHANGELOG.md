# Changelog

All notable changes to evershield are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Until 1.0, minor versions may
change rule defaults and output shapes; each such change is listed.

## [Unreleased]

### Fixed

- `evershield init` and the docs name a full action version
  (`inviy/evershield@v0.8.0`). They named `@v0`, whose action does not know
  `command: check`.

## [0.8.0] - 2026-12-24

### Added

- `evershield check`: finds your running app, opens it in the Chrome or Edge
  you already have, follows its links and reports data that arrives without
  being shown. No config and no setup. `--start` starts and stops the app,
  `--html` writes a report with pictures.
- `evershield login <name>`: sign in once per account in an ordinary browser
  window; `check` then compares what the accounts receive with what they are
  shown. The session stays in `.evershield/`, which git ignores.
- Findings are settled by experiment. A page is loaded again from its own
  recording with a value changed, and evershield watches whose page moves.
  Replays never call the app's API again.
- Rules: `surface/higher-tier-data-in-response` (a value only Pro is shown is in
  the free response, drawn as text, chart or link, or cut from a list in the
  browser), `surface/higher-tier-content-in-script`, `surface/unexplained-data`.
- Responses the page asks for, GraphQL, `__NEXT_DATA__` and React Server
  Component props are read. So are open web components, form values and text
  under a frosted panel (`backdrop-filter`).
- MCP tool `evershield_check`, and `command: check` in the GitHub Action.
- [docs/accuracy.md](docs/accuracy.md): 40 test apps, run in CI on every change.

### Changed

- **Playwright is no longer used.** `surface`, `demo` and `check` talk to an
  installed Chrome, Edge or Chromium directly. Browsers that Playwright
  downloaded are still found, and storage-state files still work. Remove
  `playwright` from your project if evershield was the only reason for it.
- `surface/obscured-content` traces blurred text to its source: high confidence
  when it follows a value from a response, not reported when it is a stand-in
  written in the page's code.
- `surface` needs only `baseUrl` in its config; accounts and pages are optional.
- `evershield` without a command prints a short start page. The full help is
  `evershield --help`.
- Releases are public as soon as the release workflow passes; they no longer
  wait for approval on npm. The workflow now also refuses a tag that is not on
  `main`.

### Fixed

- `surface/*`: no more findings for gradient or outlined headings, sections that
  fade in from a blur, live feeds and carousels, the second copy of a marquee,
  development overlays, and values written in inline code.
- `surface` no longer times out on pages that poll.
- `response/sensitive-field` recognises names such as `stripeSecretKey`, and
  ignores empty and masked values, a sign-in endpoint's own session tokens and
  Stripe client secrets.

## [0.7.1] - 2026-11-02

### Changed

- README reorganised around why evershield exists, the problem it catches,
  who it is for and its limits; a Korean README (`README.ko.md`) is added.
- `evershield demo` without Playwright explains what layer 3 would have
  shown and gives the two commands that run it
  (`npx playwright install chromium`, then
  `npx -p evershield -p playwright evershield demo`).

## [0.7.0] - 2026-11-02

### Added

- A credential name holding a placeholder (`apiKey: "your_api_key_here"`,
  `"<YOUR_API_KEY>"`, `"${API_KEY}"`, `changeme`, `xxxx`) is reported at
  info severity instead of being dropped: the build shipped without its real
  configuration. Library sample values (`test`, `example`, `sample`), code
  (`${e}`) and prose (`<binary data>`) stay silent. Info never blocks.

### Changed

- A named high-entropy value (`apiKey: "…"`) with an auth header string
  (`"Authorization"`, `"Bearer "`, `"x-api-key"`, `"x-auth-token"`) within 300
  characters is medium confidence instead of low, so it now fails the
  default gate: the value is being sent as a credential. Minifiers keep
  string literals, so the signal survives in bundles. No change on the
  false-positive corpus or on 15 popular npm tarballs.

### Fixed

- The GitHub Action's `description` is back under GitHub Marketplace's
  125-character limit (115); the 0.6.0 wording had grown it to 142, which
  blocked listing the release on Marketplace.

## [0.6.0] - 2026-11-02

### Added

- LLM provider keys: OpenRouter (`sk-or-v1-`), Groq (`gsk_`), xAI (`xai-`),
  Perplexity (`pplx-`), Hugging Face (`hf_`) and Replicate (`r8_`) are
  critical, alongside the existing Anthropic and OpenAI formats. OpenRouter
  keys are no longer reported as OpenAI keys.
- A Google API key in a file that also calls Gemini
  (`generativelanguage.googleapis.com`, `@google/genai`) is high instead of
  medium: a browser key works for Gemini once the project enables it, and
  is billed for it.
- `evershield mcp` treats results as untrusted data: every string is
  stripped of invisible and bidirectional control characters and capped at
  500 characters, and each result ends with a note that its contents came
  from the scanned files and are not instructions. A scanned repository or
  page can no longer hide text addressed to the agent in a file name or an
  identifier.
- `evershield scan <name>-<version>.tgz`: scans an npm package tarball as
  `npm pack` writes it, every text file included, so a release can be gated
  on what installers actually receive.
- Rule `artifact/sensitive-file-shipped`: an `.env`, `.npmrc`, signing
  keystore, SSH key, `.git/config` or coding-agent config in the shipped set
  is reported by path, even when binary or without a text extension.
- `artifact/source-map-published` says when a map embeds the original
  source (`sourcesContent`). In an npm tarball, maps of an open-source
  package (by its SPDX `license`) are info; a map with `sourcesContent` in a
  package without an open-source license stays high. A package's maps are
  grouped into one finding per severity.
- GitHub Action: `command` input. `command: audit` runs layer 2 and uploads
  its SARIF under the `evershield-audit` category. The default stays `scan`,
  so existing workflows are unchanged; `path` is now required only for `scan`.

### Fixed

- AWS documentation example key IDs (`AKIAIOSFODNN7EXAMPLE` and others
  ending in `EXAMPLE`) are no longer reported as live AWS keys.
- `artifact/sensitive-env-name` no longer reports a value that spells the
  name in camelCase (`RESET_PASSWORD: "resetPassword"`) or an API path, and
  reports literals in example, fixture, test and docs paths at low
  confidence. Found by scanning 15 popular npm tarballs: none now blocks.
- Google API keys ending in `-` were missed, and Anthropic, OpenAI and Slack
  keys ending in `-` or `_` were captured without their last character: the
  patterns ended in `\b`. They now end in a lookahead of their own character
  class. Found by new boundary-mutation tests (`src/rules/boundary.test.ts`),
  which generate edge values for every provider format and check them in
  twelve file contexts.

### Changed

- Docs: README, tutorial, how-to guides and CLI reference reorganized by
  reader need. The README layer table shows each layer's number and lists
  the layers in demo order.

## [0.5.0] - 2026-10-27

### Added

- `evershield demo`: runs all three layers on a built-in free/Pro app whose
  paywall is only CSS, with no config, accounts or build step. `--fixed`
  runs the same app after the fixes and reports nothing. Layer 3 runs when
  Playwright is installed and is skipped with an install hint otherwise.
  The demo exits 0; it is a demonstration, not a gate.

### Changed

- The README leads with the tier-differential checks (layers 2 and 3) and
  the demo; the build scan moves below them.
- The README and design document no longer claim that secret scanners only
  look at repositories: gitleaks and trufflehog can scan a build directory
  too. They now describe what evershield adds on that layer instead.
- npm package description and keywords updated to match.

## [0.4.2] - 2026-10-27

### Changed

- The GitHub Action's `description` is shortened to 104 characters so the
  Action can be listed on GitHub Marketplace (limit 125). Behavior is
  unchanged.

### Fixed

- `docs/rules.md`: a note about private key blocks sat between the rows of the
  secret-rule table, so the Supabase `service_role`, Stripe test key, Google
  API key, JWT and name-based rows rendered as plain text. The note now
  follows the table.

## [0.4.1] - 2026-10-20

### Fixed

- Config and `storageState` files saved with a UTF-8 byte order mark (Notepad,
  PowerShell 5's `Set-Content -Encoding utf8`) no longer fail as invalid JSON.

## [0.4.0] - 2026-10-19

### Added

- `evershield mcp`: a Model Context Protocol server over stdio for coding
  agents (Claude Code, Cursor, Codex, …), with no new dependencies. Tools
  `evershield_scan`, `evershield_recon`, `evershield_audit`,
  `evershield_surface` and `evershield_explain_rule` return the CLI's JSON
  report; findings at the gate are a verdict, not a tool error. Verified
  with the official MCP Inspector. The Claude Code plugin registers it, and
  `docs/rules.md` now ships in the package for `explain_rule`.
- Documentation site built from the repository's Markdown (`pnpm site`,
  `scripts/site.ts`) and published to GitHub Pages: overview, every rule on
  a page of its own, configuration, the false-positive corpus, the REA
  experiment, design and changelog.

### Changed

- The release workflow no longer waits three minutes for a hand-published
  version to appear: releases are only staged by the workflow and approved
  on npm, so one "already published?" check is enough.

## [0.3.2] - 2026-10-19

First release through staged publishing. Same code as 0.3.1.

### Changed

- Releases are staged, not published: the release workflow runs
  `npm stage publish` through trusted publishing, and a maintainer approves
  the staged version with 2FA before it becomes public. The workflow pins
  npm 11 (staged publishing needs 11.15+). The 0.3.1 tag was never
  published: its run used a direct `npm publish`, which the stage-only
  trusted publisher correctly refused.

## [0.3.1] - 2026-10-19 [NOT PUBLISHED]

Tagged but never on npm; see 0.3.2.

### Fixed

- The release workflow looks for an already-published version for up to
  three minutes before publishing. 0.3.0 was published by hand moments
  before its tag and was still being processed by the registry, so the
  run tried to publish again and failed.

## [0.3.0] - 2026-10-19

The attacker's view: what reverse-engineering tools recover, checked
against REA itself, across web builds and mobile and desktop app packages.

### Added

- CI also runs the full check on Windows.

- `evershield recon <dir|app>`: the attacker's view of a build or app
  package. Lists what is worth taking (gated like `scan`) and the map any
  tool reconstructs anyway (hosts, API paths, source map coverage, public
  env names). `--rea` / `--rea-bin <path>` runs REA's static analyzer on the
  same target and checks each finding's value against its output in memory;
  a requested REA check that cannot run exits 2. Rules can now report the
  unredacted value through an in-process `onMatch` callback that is never
  serialized.
- `evershield scan` takes app packages: Android `.apk`/`.aab`, iOS `.ipa`
  and Electron `.asar`, read in memory with no new dependencies. JS bundles
  are scanned as text; Hermes bytecode (through its string table), DEX,
  compiled Android XML and resources, binary plists and the iOS executable
  as strings. `*.bundle`, `*.jsbundle`, `*.hbc` and `*.dex` in a directory
  are read the same way, so an Expo export scans directly.
- `experiments/rea`: reproducible check of what REA recovers from a leaky
  app and from the same app fixed with evershield.
- False-positive regression corpus (`pnpm corpus`, `docs/corpus.md`): 42
  pinned browser packages and 9 default framework builds, checked in CI on
  rule changes and weekly. Every accepted finding carries a reason.

### Fixed

- `recon --rea` on Windows: npm installs `rea` as `rea.cmd`, which needs a
  shell; arguments are quoted for cmd.exe. Found when `npm publish` from
  Windows failed in the recon test.
- `artifact/secret-like-string`: a private key block needs a base64 body;
  PEM-parsing code that only names the header (auth0-spa-js) is no longer
  a critical finding. Dotted identifiers such as `auth0.lock.getTokenSilently`
  are no longer high-entropy credentials.
- `artifact/sensitive-env-name`: URN, URL and prose values (an OAuth
  grant-type URN in auth0-spa-js) no longer count as secret-shaped.
- `artifact/internal-endpoint`: private IPs count at medium only in a URL or
  with a port; bare literals in comments and grammars are low/low, and DOIs
  and out-of-range octets no longer match.
- `surface/obscured-content`: a label next to a mask ("Burstiness score
  ●●●●") is a placeholder, the fix the rule recommends, not a finding.
- The release workflow installs Chromium before `pnpm check`; without it the
  layer 3 browser test fails in CI by design, which failed the v0.2.0 run
  (0.2.0 itself was published by hand and is unaffected).

## [0.2.0] - 2026-10-19

Layers 2 and 3: what each identity receives, and what each identity's
browser holds but cannot see.

### Added

- Layer 3: `evershield surface` opens configured pages as each identity in
  headless Chromium (Playwright, optional peer dependency) and records text
  with its visibility, `data-*` attributes, inline scripts and web storage.
  Rules: `surface/hidden-higher-tier-content`, `surface/obscured-content`,
  `surface/expected-absent-present`.
- `surface` block in `evershield.config.json`: identities by header, cookie
  (env references only) or Playwright storage state; per-page `waitFor`,
  `absentText` and `absentSelectors`. Ignore `path` globs match the page
  path for DOM evidence.

- `evershield init` detects the framework, build directory and package
  manager, and writes `evershield.config.json` and a GitHub workflow.
  Never overwrites without `--force`.
- Claude Code plugin (`/plugin marketplace add inviy/evershield`): an
  exposure-guard skill and an `/evershield` command.
- Layer 2: `evershield audit` calls configured endpoints as each identity
  (credentials from environment variables only) and compares responses.
  Rules: `response/expected-absent-field-present`,
  `response/sensitive-field`, `response/higher-tier-field-in-lower-tier`,
  `response/identical-across-tiers`.
- `audit` block in `evershield.config.json`; ignore `path` globs match
  `METHOD /path` for response findings.
- SARIF logical locations for response evidence.

### Fixed

- The release workflow skips `npm publish` when the tagged version is
  already on npm, so re-tagging a published version no longer fails.
- `evershield init` passes `version: 10` to `pnpm/action-setup` when
  package.json has no `packageManager` field; the action fails without one.

## [0.1.0] - 2026-10-16

First release: layer 1, the built-artifact scan.

### Added

- `evershield scan <dir>` scans a directory of built files for what should
  not reach the browser.
- Rules, each with a documented severity/confidence rationale and
  true-positive and false-positive tests:
  - `artifact/secret-like-string`: AWS, GitHub, Stripe, Slack, OpenAI and
    Anthropic key formats, private key blocks, Supabase `service_role` JWTs,
    and name-based high-entropy values.
  - `artifact/source-map-published`: shipped `.map` files and inline maps.
  - `artifact/sensitive-env-name`: server-only variable names, with or
    without an adjacent secret-shaped value.
  - `artifact/internal-endpoint`: private IPs, internal hostnames,
    development fallbacks.
- Adapters: `nextjs` (scans only browser-facing files of a `.next/` build)
  and `plain`.
- Output: text, `--format json`, `--format sarif` (2.1.0); `--output <file>`.
- Gate: `--fail-on` and `--min-confidence`, default severity ≥ high with
  confidence ≥ medium. Exit codes 0 / 1 / 2.
- `evershield.config.json`: gate override and ignore rules that each
  require a reason; ignored findings stay counted.
- GitHub Action (`inviy/evershield@v0`) that scans, uploads SARIF to code
  scanning, then fails on blocking findings.
- Matched values are redacted in every output format.

[Unreleased]: https://github.com/inviy/evershield/compare/v0.8.0...HEAD
[0.8.0]: https://github.com/inviy/evershield/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/inviy/evershield/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/inviy/evershield/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/inviy/evershield/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/inviy/evershield/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/inviy/evershield/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/inviy/evershield/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/inviy/evershield/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/inviy/evershield/compare/v0.3.0...v0.3.2
[0.3.1]: https://github.com/inviy/evershield/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/inviy/evershield/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/inviy/evershield/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/inviy/evershield/releases/tag/v0.1.0
