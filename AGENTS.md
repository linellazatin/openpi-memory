## What this is

`openpi-memory` is a global persistent memory extension for the [pi coding agent](https://pi.dev). It lets the agent remember what it learns across sessions, globally, inspired by Claude Code's auto-memory. It is a port of [openclaude-memory](https://github.com/linellazatin/openclaude-memory) to pi's extension API.

The package is published as `@openlines/openpi-memory`. A future migration to the [nanomneme](https://github.com/linellazatin/nanomneme) SQLite/FTS5 core is under consideration.

## Commands

```bash
npm test
# runs: node tests/core.test.mjs && node tests/extension.test.mjs

npm run typecheck
# runs: tsc --noEmit
```

## Architecture

The repository is a pi coding-agent extension. It uses flat files as the memory store, with a shared-store mode (`shared_dir`) adapted from openclaude-memory's locking and removal conventions for same-user collaboration.

Top-level layout:

- `.github/` — repository automation
- `.pi/` — pi-specific configuration
- `docs/` — documentation
- `extensions/` — extension entry points
- `skills/` — agent skills
- `tests/` — test suite (core and extension tests, plus a host-load smoke test)
- `AGENTS.md`, `README.md` / `readme.md` — agent and user documentation
- `package.json`, `package-lock.json`, `tsconfig.json` — package and TypeScript configuration
- `CHANGELOG.md`, `LICENSE`

Recent versions noted in the README:

- **v0.3.15**: pi 1.12.0 compatibility coverage and CI streamlining (CI + docs only). Matrix streamlined to 1.0.0 (floor), 1.2.0 (lockfile baseline), and 1.12.0 (assessed), with cohort verification for releases that pin Pi siblings exactly; no pi API migration or source changes. Regression suite unchanged at 148 core and 18 extension checks, passing on pi 1.12.0. Also adds a weekly canary workflow that tests the registry's current latest stable pi and opens an issue on failure.
- **v0.3.14**: pi 1.0.0 floor (CI matrix is now 1.0.0 through 1.8.0; pi 1.8.0 added with no pi API migration) and memory-file fixes: handoff rewrites read the full `HANDOFF.md` before rewriting so retained history never falls below `handoff_keep`; non-object `memory.jsonc` roots surface the parse-failure diagnostic; the 500-character summary cap is codepoint-safe; `HANDOFF.md` writes are atomic. Regression suite: 148 core and 18 extension checks on pi 1.0.0, 1.2.0, 1.6.0, 1.7.0, and 1.8.0.
- **v0.3.13**: pi 1.7.0 compatibility (CI matrix + docs only). Pi 1.7.0 added to the matrix; compatibility documentation refreshed; deliberate `session_compact_failed` omission and shared-store independence documented. No pi API migration; regression suite unchanged at 145 core and 18 extension checks.
- **v0.3.12**: pi 1.6.0 compatibility and fixes for disabled handoffs, pin metadata, blank mutation queries, migration retries, and indexed-only search. Regression suite: 145 core and 18 extension checks on pi 1.2.0 and 1.6.0.
- **v0.3.11**: bounded handoff entries (12 KiB including metadata/markers), tail history reads (50 KiB), UTF-8-safe truncation, and legacy newline handling. Pi 1.5.0 joins CI; the npm package includes the changelog.
- **v0.3.10** — pi 1.2 compatibility: custom-message runs do not advance user-prompt injection state or consume handoffs; legacy events remain supported. Lockfile dev baseline is pi 1.2.0; CI covers 0.87.0, 0.99.1, 1.1.0, and 1.2.0.
- **v0.3.9** — shared-store coordination with openclaude-memory; read-only missing-index reads, locked async recap retirement, directory-pinned mutations, bounded local contention, no-follow/bounded reads, per-file rollback, refreshed frontmatter metadata, and exclusive config publication. Verified against pi 0.99.1 and pi 1.0.0 (API additions only) with no source changes.

## Testing and operational quirks

- Missing-index reads stay in memory. Startup recap retirement is async and locked; await it before session-start processing finishes.
- Mutations retain the acquired directory across config changes. Local contention refuses after about 500 ms; shared mode waits about 2 s and retries once after 1 s. Never bypass a busy lock.
- Carry-over locks local then shared and respects both removal lists. Shared removal intent is recorded before deleting discoverability. New topics preserve unrelated unindexed slug owners.
- Reads verify no-follow regular-file descriptors; previews/search are bounded after opening. Atomic writes flush/clean temporary files, and ordinary write failures attempt rollback. Do not claim multi-file crash atomicity or atomic compare-and-unlink leases.
- Current baseline: 148 core and 18 extension checks pass on pi 1.0.0 and 1.2.0 (locked baseline), with typecheck clean; 1.12.0 was verified in the 1.12.0 assessment and 1.6.0, 1.7.0, and 1.8.0 in earlier releases. Older v0.3.12 verification: 141 core and 17 extension checks on 1.6.0; 141 core checks and typecheck on 0.87.0 and 1.5.0. Prior 134-check verification covered 0.99.1, 1.1.0, and 1.2.0. CI targets three matrix versions (1.0.0 floor, 1.2.0 lockfile baseline, 1.12.0 assessed), and a weekly `pi-canary.yml` run tests the registry's current latest stable and opens an issue on failure; new minors join the matrix only through a full assessment; the committed lockfile dev baseline remains 1.2.0, while CI's matrix install overrides it per leg; all legs run the full 18 extension checks because the two built-in collision checks require pi >=0.99. OpenCode's optional real-process shared-writer check also exercises this core. Its per-request injection differs from pi's unchanged scheduled injection.
- Keep full development and production-only audit results separate. The locked pi 1.2.0 host brings upstream advisories; the extension does not ship that lock or host. Recheck both scopes before claiming an audit is clean. See [development audit notes](docs/architecture.md#development).

- There are two test targets: `tests/core.test.mjs` and `tests/extension.test.mjs`. Run the narrowest relevant test before the full suite when changing behavior.
- `npm test` chains both test files with `&&`, so a failure in the first stops the second.
- `tsconfig.json` is present and `typecheck` uses `tsc --noEmit`; there is no build script.
- Keep secrets and generated output out of tracked configuration.

## Key files

- `package.json` — scripts and package metadata for the npm package
- `tsconfig.json` — TypeScript configuration for `tsc --noEmit`
- `tests/core.test.mjs` — core memory behavior tests
- `tests/extension.test.mjs` — extension integration tests
- `extensions/` — extension source/entry points
- `AGENTS.md` — guidance for coding agents working in this repository
<!-- opl-init:fp 150779bf5a833b42 -->
