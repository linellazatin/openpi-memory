# Changelog

All notable changes to this project will be documented in this file.

## [0.3.15] - 2026-12-28

### Changed

- Streamlined the CI compatibility matrix to pi 1.0.0 (floor), 1.2.0 (lockfile baseline), and 1.12.0 (assessed), plus a verification step that checks the installed `@earendil-works/pi-*` cohort matches the selected release wherever that release pins its siblings exactly (1.12.0 does; the caret-era 1.0.0 and 1.2.0 lanes keep their previous behavior and report the skip). No pi API migration was required: pi 1.12.0 is a small host delta (a `semver` security bump, a `bash` timeout-message fix, and Radius/Google wording) outside the extension's used surface.
- Added a weekly canary workflow (`pi-canary.yml`) that runs the full suite against the registry's current latest stable pi and opens an issue when it fails; new minors join the compatibility matrix only through a full assessment.

### Dependency audit

- The unchanged pi 1.2.0 development lock inherits upstream advisories through the Pi host, including `cross-spawn`, `undici`, and `ws`. The extension does not bundle the host or this lockfile. The production-only audit and the packed consumer tested with pi 1.12.0 reported no advisories. See the [development notes](docs/architecture.md#development) for audit scope and commands.

### Tests

- Typecheck, 148 core checks, and 18 extension checks pass on pi 1.12.0; the pi 1.2.0 lockfile baseline is unchanged.

## [0.3.14] - 2026-12-04

### Fixed

- Handoff rewrites (`writeHandoff`, `replaceLatestHandoffWithCompactionSummary`) now read the full `HANDOFF.md` before rewriting instead of only the 50 KiB tail, so `handoff_keep` ≥ 5 no longer silently drops the oldest retained entries once the file grows past the tail-read window. Injection reads remain tail-bounded.
- `memory.jsonc` files whose root is not an object (array, string, number, or boolean) now surface the once-per-distinct-error parse-failure diagnostic instead of silently falling back to all defaults.
- The 500-character `write_memory` summary cap now caps codepoints instead of UTF-16 code units, so a trailing surrogate pair is no longer split into a persisted U+FFFD in `MEMORY.md` while the frontmatter kept the raw surrogate.
- `HANDOFF.md` writes now use the store's atomic tmp+fsync+rename path like every other store write.

### Changed

- Added pi 1.8.0 to the CI compatibility matrix. No pi API migration was required: the 1.8.0 breaking changes (`getShellConfig()` env command transport, `SessionManager.open()` session-dir semantics, OpenRouter image API rename) are outside the extension's used surface.
- Raised the pi floor from 0.87.0 to 1.0.0 in peerDependencies and devDependencies. The CI matrix is now 1.0.0 (floor), 1.2.0 (lockfile baseline), 1.5.0, 1.6.0, 1.7.0, and 1.8.0; the 1.1.0 leg and its host-package pinning were dropped, and every leg runs the full 18-check extension suite (the two built-in collision checks require pi >=0.99).

### Tests

- Typecheck, 148 core checks, and 18 extension checks pass on pi 1.0.0, 1.2.0, 1.6.0, 1.7.0, and 1.8.0; the pi 1.5.0 leg runs in CI.

## [0.3.13] - 2026-12-02

### Changed

- Added pi 1.7.0 to the CI compatibility matrix, retaining the pi 0.87.0 floor and pi 1.2.0 lockfile dev baseline.
- Refreshed compatibility documentation for pi 1.7.0 and formalized the lockfile baseline posture (per-leg CI installs override it); no pi API migration was required.
- Documented the deliberate `session_compact_failed` omission and the independence of `--agent-dir`/`PI_CODING_AGENT_DIR` and `PI_SHARED_MEMORY_HOME` from the shared store.
- Clarified the memory skill (`skills/memory/SKILL.md`) for straight-forward use: it now states the index path explicitly (local vs. shared, switching on `shared_dir`, plus a cross-tool caution for the shared store), shows full ISO 8601 dates with host timezone offset in both format examples, documents `shared_dir` semantics, `HANDOFF.md`, and compaction reinjection, adds a known-failure-modes section (pinned-entry removal -> unpin first, ambiguous matches -> exact or narrower query, transient busy results), reframes `/memory` as user-invoked with the full command surface (`/memory <text>`, `search`, `pin`/`unpin`, `remove`, `consolidate`) in a table, and defers detailed operation mechanics to `docs/architecture.md`.

### Tests

- Typecheck and 145 core and 18 extension checks pass on pi 1.2.0, 1.6.0, and 1.7.0; 1.7.0 was additionally verified with a live pi session (real CLI, local litellm-proxy, isolated `--agent-dir`) completing real `write_memory`/`MEMORY.md`/`memory.jsonc` operations end to end.

## [0.3.12] - 2026-11-24

### Fixed

- Honored disabled handoffs when injecting prompts and deciding handoff-aware continuation; existing history stays on disk.
- Parsed pin flags before the summary, preserving literal `[pin]` text in summaries; pinning also clears stale markers.
- Rejected blank removal and pin queries instead of mutating a sole matching topic.
- Reused identical numbered migration destinations on carry-over retries.
- Restricted body search to indexed topics so removed entries stay undiscoverable and browser results remain usable.

### Changed

- Added pi 1.6.0 to the CI compatibility matrix, retaining the pi 0.87.0 floor and pi 1.2.0 lockfile dev baseline.
- Refreshed compatibility documentation after assessing pi 1.6.0; no pi API migration was required.

### Tests

- Added regression coverage for disabled handoff injection, pin-like summary text, blank mutation queries, indexed-only search, and numbered migration retries. Typecheck, 145 core checks, and 18 extension checks pass on pi 1.2.0 and 1.6.0.

## [0.3.11] - 2026-11-04

### Fixed

- Capped raw and summary handoff entries at 12 KiB including metadata and truncation markers, without splitting UTF-8 characters.
- Bounded handoff history reads to the final 50 KiB for injection and mutations. Oversized legacy entries are marked and capped; complete newer entries take precedence over partial older entries. Retention may keep fewer than `handoff_keep` entries when older history exceeds the read window.
- Preserved entry separation when a legacy handoff lacks a final newline.

### Changed

- Added pi 1.5.0 to the CI compatibility matrix, retaining the pi 0.87.0 floor and pi 1.2.0 lockfile dev baseline.
- Included `CHANGELOG.md` in the npm package for pi 1.5 extension-update notices.
- Refreshed compatibility documentation after reassessing pi 1.3–1.5 release changes; no pi API migration was required.

### Tests

- Added seven handoff regressions covering byte limits, UTF-8, bounded reads and mutations, latest-entry selection, exact-boundary preservation, and legacy newline separation. Typecheck and all 141 core checks pass on pi 1.5.0 and 0.87.0; extension checks pass 17 on 1.5.0 and 15 on the floor.
- Verified pi 1.5.0 schema validation and execution for all three memory tools, including rejection of missing required fields and an invalid write mode. Live-provider compaction and interactive terminal rendering were not tested.

## [0.3.10] - 2026-10-13

### Fixed

- Skip pi 1.2 custom-message `before_agent_start` events without advancing the user-prompt injection interval or consuming a handoff. Older events without `messageType` retain their existing behavior.

### Tests

- Added user/custom/legacy injection scheduling and startup/post-compaction handoff regression checks.
- Typecheck and 134 core checks pass on pi 0.87.0, 0.99.1, 1.1.0, and 1.2.0; extension checks pass 15 on the floor and 17 on newer hosts (the two collision checks require pi >=0.99).
- Updated the lockfile dev baseline to pi 1.2.0 and added a CI matrix for pi 0.87.0, 0.99.1, 1.1.0, and 1.2.0. The 1.1.0 target aligns host-package versions to avoid incompatible 1.2 transitive dependencies.

## [0.3.9] - 2026-10-03

### Fixed

- Kept missing-index reads read-only and awaited locked startup recap retirement, preserving pins and shared removal intent.
- Bounded local contention, retained the acquired directory across config changes, and rechecked stale lock inode/mtime.
- Locked migration local then shared, respected both removal lists, and retained unrelated unindexed slug owners.
- Verified no-follow descriptors, bounded previews/search after opening, flushed/cleaned atomic temporary files, and attempted rollback after ordinary write failures.
- Refreshed current frontmatter name, description, and timestamp metadata in both write modes.
- Refused FIFOs on nonblocking descriptor reads; exclusive config publication preserved racing creators and existing backups.

### Tests

- 134 core checks, 12 real pi-loader checks, and typecheck passed on pi 0.99.1 and pi 1.0.0. The 0.99.2–1.0.0 API surface changes were additive only; no source changes were required. The lockfile/CI dev baseline moved to pi 1.0.0.
- The OpenCode sibling's real-process shared-writer check preserved bodies, pins, removals, foreign entries, and cleanup.

### Documentation

- Clarified per-file recovery boundaries, lock timings, delayed index creation, and the different injection semantics.

## [0.3.8] - 2026-09-30

### Changed
- Supported runtime floor raised to pi `0.87.0`: `peerDependencies` and `devDependencies` are now `>=0.87.0` (dev resolves to the newest published pi, currently `0.99.1`). `engines.node` raised to `>=22.19.0`, matching pi 0.99's own requirement.
- Re-assessed against pi `0.99.1` (codemode + MCP, terminal-derived `system` theme, tool `exposure`/`annotations`, `outputSchema`, virtual modules). No source migration required: every imported symbol, event payload, `ctx.ui.custom` overlay signature, and theme token in use is unchanged, name collisions with `builtin:mcp` (`/mcp`) and `builtin:llama` (`/llama`) were checked and are clear, and `compaction_end` is still delivered only to UI listeners — `session_compact` remains the correct auto-resume seam.

### Added
- Built-in name-collision guard in the host-load smoke test: `LoadExtensionsResult.warnings` is pinned as empty, and `DefaultResourceLoader` is driven with stand-in built-ins claiming the resource names pi claims today (`/mcp`, `/llama`, `codemode`, `tool_search`) with a positive control proving the guard fires. Skipped on pi `<0.99`, which has no replacement-warning mechanism.

## [0.3.7] - 2026-09-22

### Changed
- Dev/typecheck baseline bumped to pi `0.87.0` (`@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` devDependencies). The supported runtime floor is unchanged (`peerDependencies >=0.84.2`); the extension's hooks were verified against both `0.84.2` and `0.87.0` with no source migration required.

### Added
- Host-load smoke test (`tests/extension.test.mjs`) that loads the real `extensions/index.ts` through pi's own loader (`discoverAndLoadExtensions`) and verifies clean load/compile, registration of all four event handlers, three tools, and the `/memory` command, `session_start` file bootstrapping, and `before_agent_start` memory injection. `npm test` now runs both smoke suites (core logic + host-load wiring).

## [0.3.6] - 2026-09-15

### Fixed
- `shared_dir` now uses PID-aware strict locks, including one-time carry-over; a busy co-tenant is never overwritten.
- Shared removals now use openclaude-memory's `.ocl-removed` convention, so its repair flow does not resurrect intentionally removed topics.
- Shared/manual files must be regular safe Markdown files; symlinks, hidden/internal files, and `MEMORY.md` as a topic are rejected.
- Slug collisions receive numeric topic filenames, carry-over restores missing index lines for identical files, and browser/search index reads are bounded to 50 KiB.

## [0.3.5] - 2026-08-29

### Fixed
- Target entries by exact filename, preventing index mismatch - pin and remove operations now resolve via filenames rather than display names to prevent targeting duplicate or matching substrings.
- If an entry is removed from disk while the overlay is open, pending pin/remove actions are safely dropped instead of throwing an error.

## [0.3.4] - 2026-08-29

### Changed
- `last-session-recap` retired — `write_memory` rejects the topic (all slug aliases); it duplicated the durable facts consolidation already writes and bloated `MEMORY.md` on every run
- Consolidation prompts now use the current `memory.jsonc` persist rules instead of a separate hard-coded policy; both manual and automatic consolidation are told not to write a session recap
- Automatic threshold consolidation now stores pi's compaction summary as the `HANDOFF.md` entry (capped, headings demoted, marked consumed to avoid double-injection) instead of a raw last-messages scrape

### Added
- One-time startup cleanup removes existing `last-session-recap` index lines from both local and shared `MEMORY.md`; the topic file on disk is kept (temporary: `retireRecapEntries` will be removed once this cleanup is no longer needed)

## [0.3.3] - 2026-08-28

### Fixed
- `write_memory` now rejects structural topic names, normalizes/caps one-line index summaries, and safely quotes frontmatter metadata — prevents malformed injected index entries
- Memory index, topic preview, and body-search reads are bounded before allocation; oversized files show a truncation notice instead of stalling pi
- Handoff-aware auto-resume now requires a strong unfinished-work phrase (`need to`, `next step`, `pending`, etc.) instead of generic narrative words such as `then`, `should`, or `next`

## [0.3.2] - 2026-08-19 BUGFIXES + HARDENING

### Fixed
- `compaction_end` was never delivered by the pi runtime (verified against installed `@earendil-works/pi-coding-agent`) — `auto_resume_after_threshold_compaction`, `consolidate_on_compact`, and handoff-aware auto-resume were silently inert. Moved the logic to `session_compact`, which is actually wired to extensions
- JSONC comment-stripping regex broke on `//` inside string values (e.g. a URL) — silently reset the whole config to defaults. Now string-literal-aware
- `maintainIndex` only ran on `write_memory`, not `remove_memory`/`pin_memory` as `docs/configuration.md` claimed — now runs on all three
- `readHandoff()` lacked the legacy-path migration `writeHandoff()` had — a pre-upgrade `HANDOFF.md` could be missed on first read after upgrading
- Path traversal via unsanitized filenames parsed from `MEMORY.md` — filenames containing `/`, `\`, or `..` are now rejected at parse time
- `write_memory`'s prompt guideline referenced a non-existent `overwrite: true` param — corrected to `mode: "replace"`
- Two bugs caught by the new type-checking below: a missing `description` theme function in the `/memory remove` confirmation dialog; `executeWriteMemory`'s `overwrite` param missing a default
- `remove`/`pin` on an ambiguous topic query's exact name match wins outright, ambiguous query refuses to mutate and lists the candidates instead
- Silent `catch` blocks (config parse, index read, `shared_dir` carry-over) now emit a `[openpi-memory]` diagnostic to stderr instead of failing invisibly — the config-parse path dedups so a persistently-broken `memory.jsonc` logs once, not every turn

### Added
- `tsconfig.json` + `npm run typecheck`, wired into CI — `extensions/index.ts` was never statically checked before
- CI now runs `npm test`/`typecheck` on every push/PR and before publish — previously never ran in CI at all
- Documented the unlocked `shared_dir` carry-over race as a known, scoped limitation (`docs/faq.md`, `docs/shared-directory.md`)
- `decideCompactionAction` pure function extracted from the `session_compact` handler so the auto-resume is unit-testable without a live pi session
- `writeHandoff` now returns a `'written' | 'empty' | 'disabled'` status; a compaction that produces no handoff is now logged
- Advisory `peerDependencies` on `@earendil-works/pi-coding-agent`/`pi-tui` (`>=0.84.2`, the verified floor) + a supported-version note in the README — not hard-enforced (pi provides its own copy at runtime); the real drift-catcher stays `npm run typecheck`

## [0.3.1] - 2026-08-19 HOTFIX++

### Changed
- `shared_dir` carry-over is now merge-aware: appends missing local entries into the shared `MEMORY.md` instead of skipping when the shared dir already has content (e.g. written by openclaude-memory); filename collisions with differing content are resolved with a `-opim` suffix; identical-content collisions are a no-op
- `shared_dir` carry-over completion is now marked by a sentinel file (`~/.pi/agent/memory/.shared-dir-migrated`) instead of only an in-process flag — every process start after the first successful merge skips it in a single `fs.existsSync` check instead of re-reading and re-comparing every local and shared file on every pi session start

## [0.3.0] - 2026-08-16

### Added
- `shared_dir` config key (boolean, default `false`) — opt-in: when `true`, redirects the memory index and topic files from `~/.pi/agent/memory/` to `~/.agents/memory/`, a location intended to be shared across tools using the same on-disk format (e.g. openclaude-memory for opencode)
- One-time local carry-over when `shared_dir` first resolves `true`: existing index + topic files are backed up to `~/.pi/agent/memory-backup-before-shared-dir/`, then copied (never moved) into the shared directory; the legacy directory and its files are never modified or deleted; existing files at the destination are never overwritten; runs at most once
- Real cross-process advisory file lock (`.lock` file, atomic `wx` create, ~10s staleness reclaim) replacing the previous in-process-only mutex — needed once the memory directory can be shared by more than one process
- Atomic writes for `MEMORY.md` and topic files (write to temp file, then rename) — removes the risk of a partial/corrupted file on crash or lock failure mid-write
- `getMemoryDir()` / `getMemoryIndex()` exports — resolve the active storage location based on `shared_dir`; replace the old fixed `MEMORY_DIR` / `MEMORY_INDEX` constants

### Changed
- Config file renamed and relocated: `RULES.jsonc` (inside `memory/`) → `memory.jsonc` (one level up, sibling of `memory/`) — config now always stays per-tool regardless of `shared_dir`
- `parseRules()` falls back to the legacy `RULES.jsonc` path when `memory.jsonc` doesn't exist yet: backs it up to `RULES.jsonc.bak`, then copies its content forward; the legacy file is never deleted or moved

## [0.2.0] - 2026-08-16

### Added
- `/memory consolidate` command — sends a structured prompt to the agent to scan the conversation and call `write_memory` for each undocumented fact, decision, discovery, or config detail; also writes a `last-session-recap` entry for next-session orientation
- `CONSOLIDATION_PROMPT` constant in `memory-core.mjs` — used by the manual `/memory consolidate` path (full conversation scan)
- `buildCompactionConsolidationPrompt(summary)` function in `memory-core.mjs` — targeted prompt that feeds pi's compaction summary directly, skipping the full conversation scan
- `session_compact` hook to capture `event.compactionEntry.summary` for use by `compaction_end`
- `consolidate_on_compact` RULES.jsonc config key (boolean, default `false`) — when enabled, fires after threshold compaction instead of the plain `"Continue."` nudge; uses the compaction summary as input
- `last-session-recap` memory topic — a replace-mode entry written as the final step of consolidation; injected on the next session start as part of the normal `## Global Memory` block

### Changed
- `MAX_BYTES` increased from 25 KB to 50 KB — needed headroom for indexes that grow through repeated consolidation sessions
- Default `max_lines` increased from 200 to 300 — more realistic baseline for consolidated usage
- `max_lines` valid range ceiling raised from 500 to 1000 — power users can configure larger indexes
- `compaction_end` handler now checks `consolidateOnCompact` before existing auto-resume paths; `consolidate_on_compact: true` supersedes both `auto_resume_after_threshold_compaction` and handoff-aware detection
- `consolidate_on_compact` path feeds pi's already-generated compaction summary to the agent instead of asking it to re-scan conversation history — one fewer LLM turn; falls back to full scan if no summary is cached

## [0.1.0] - 2026-08-13

### Added

- **Memory Types taxonomy** in `SKILL.md` — 4-type organizing convention (`user`, `feedback`, `project`, `reference`) with per-type guidance on when to save, body structure, and the `Rule → Why → How to apply` scaffold for `feedback`/`project` types.
- **Proactive save triggers** in `SKILL.md` — type-driven "save proactively when..." list replaces vague "when in doubt" prose.
- **Freshness verification** section in `SKILL.md` — verify file paths, function names, and config flags against the codebase before acting on memory.
- **Cross-linking convention** in `SKILL.md` — `[[slug]]` syntax to reference related topic files in body content.
- **`mode` parameter** on `write_memory` (`"append"` | `"replace"`, default `"append"`). `"replace"` overwrites the topic body preserving frontmatter — mirrors `overwrite: true` semantics. Backwards compatible: `overwrite: true` still works as a deprecated alias.
- **Pin-preservation note** in `SKILL.md` — `write_memory(pin: false)` on an already-pinned entry does not unpin it; must use `pin_memory({ pin: false })` explicitly.
- **TUI browser section** in `SKILL.md` — keybindings and usage for the `/memory` interactive browser and `/memory search`.

### Changed

- **`never_persist` defaults** rewritten to principle-based exclusions: code patterns derivable from codebase, git history, debugging fix recipes, ephemeral task state, things in AGENTS.md/CLAUDE.md, large code blocks. Existing `RULES.jsonc` on disk is unaffected — only fresh installs receive the new defaults.
- **`maintainIndex` two-pass rewrite** — pass 1 builds `Map<filename, best_line>` (most-recent date wins, orphans excluded); pass 2 rebuilds in original order. No null values in result, no `.filter()` call. Behavior equivalent for well-formed indexes.
- **`readMemoryIndex` byte/line truncation** split into two separate messages: line-limit (`exceeds N-line limit`) and byte-limit (`exceeds 25 KB size limit`).

### Fixed

- `INITIAL_RULES_JSONC` had duplicate `max_lines`, `stale_after_days`, `inject_every_n_turns` keys appended after `auto_resume_after_threshold_compaction` — removed.
- `compaction_end` handoff-aware detection now correctly scoped to `reason === 'threshold' && !willRetry` (previously fired on all compaction reasons including manual and overflow).
- Removed unused `DEFAULT_AUTO_RESUME_AFTER_THRESHOLD` local const in `index.ts`.
- **TUI browser: removed entry persisted in list after remove (BUG)** — `browseEntries` used `?? e` fallback when re-reading the index after a mutation, which re-inserted removed entries (their filename is gone from the index so `byFile.get()` returned `undefined`, triggering the fallback). Fixed by dropping the fallback and filtering `undefined` — removed entries now disappear from the list immediately on the next loop iteration.

## [0.0.4] - 2026-08-09

### Added

- **Auto-resume after threshold compaction** — opt-in nudge (`auto_resume_after_threshold_compaction` in `RULES.jsonc`) + handoff-aware keyword detection to send `"Continue."` when agent finishes a task and threshold compaction fires. Handoff content is scanned for keywords ("need to", "should", "waiting for", "pending", "next", "then") to detect incomplete work - directly complements 0.0.3 `compaction handoff` feature.

## [0.0.3] - 2026-08-08

### Added

- **Compaction handoff** — on `session_before_compact`, the last assistant messages before the context cut are extracted, converted to terse bullet points, and appended to `HANDOFF.md`. The most recent entry is injected into the system prompt after MEMORY.md so the agent can resume in-flight work without the user re-explaining. Configurable via `handoff_keep` in `RULES.jsonc` (default: 3 entries retained; 0 disables).
- **`/memory search <query>`** — case-insensitive substring search across the memory index (name, filename, summary) and all topic file bodies. Results open in the full interactive browser (same pin/unpin, remove, detail view as `/memory`) filtered to matching entries.

### Changed

- **Full box border on all overlays** — replaced bare horizontal rules with complete Unicode box drawing (`┌─┐` / `│ │` / `└─┘`)
- **Detail view: 6-line content preview** — truncated body shows `… N more lines (filename.md)`; keeps actions always visible
- **Detail view: title capped at 6 words** — long topic names are shortened with `…`
- **List view: selection position persisted** — highlight survives detail view, pin/unpin, and remove; removal moves cursor to the next entry

## [0.0.2] - 2026-08-08
(RE-PACKAGED) Initial port of [openclaude-memory](https://github.com/linellazatin/openclaude-memory) from opencode to pi coding agent.

### What's included (for pi)

- `write_memory`, `remove_memory`, `pin_memory` tools registered via `pi.registerTool()` with typebox schemas (replaces opencode's `tool` hook + zod)
- `before_agent_start` hook injects `MEMORY.md` + rendered rules into the system prompt once per user prompt, throttled by `inject_every_n_turns` (default: 5)
- `session_before_compact` hook resets injection state so the first prompt after compaction always re-injects
- `/memory` command registered via `pi.registerCommand()` with four branches: show index, store, pin/unpin, remove
- `skills/memory/SKILL.md` with pi Agent Skills frontmatter
- `RULES.jsonc` replaces `RULES.md` — structured JSON with `//` comment support; rule arrays rendered to markdown at injection time (no token overhead vs the old markdown file)
- Storage path: `~/.pi/agent/memory/` (respects `PI_CODING_AGENT_DIR`)
- 34 smoke tests, zero framework, plain `node test.mjs`

### Added (for pi)

- **`overwrite` parameter on `write_memory`** — `overwrite: true` replaces the full topic body in-place (frontmatter preserved, `last_updated` refreshed). Use for state entries like hardware specs, config, and user preferences. Default (`false`) appends under a `## YYYY-MM-DD` date heading as before.
- **Interactive `/memory` browser** — `/memory` with no args now opens a navigable overlay instead of a plain-text table:
  - List view: all topics with date and pin/stale status; `↑↓` to navigate, `enter` to open detail, `p` to pin/unpin in-place, `esc` to exit
  - Detail view: full Markdown-rendered topic body, metadata (summary, date, pin/stale), and action list (Pin/Unpin, Remove, Back); `p` hotkey for pin/unpin; any action or `esc` returns to the list
- **`last_updated` in topic frontmatter** — every topic file now tracks both `created` and `last_updated`, both as full ISO 8601 datetime strings with host timezone offset (e.g. `2026-08-07T01:15:30+08:00`)
- **Full datetime in index entries** — `MEMORY.md` index stamps use the same full ISO 8601 format; old date-only entries remain readable (the stale regex handles both formats)
- **`promptSnippet` and `promptGuidelines` on `write_memory`** — the tool now appears in pi's "Available tools" section every turn and carries two guideline bullets in the "Guidelines" section, independent of `inject_every_n_turns`. This closes the gap where the model had no reminder to persist on turns between injections
- **`session_start` hook** — bootstraps `~/.pi/agent/memory/` directory, `MEMORY.md`, and `RULES.jsonc` on extension load; also resets injection state (`_injectedOnce`, `_turnCount`) for clean per-session behavior. Previously files were only created on the first user prompt, making upfront customisation of `RULES.jsonc` impossible
- **`readIndexEntries()`** — exported helper that returns structured entry objects `{name, filename, date, summary, pinned, stale}` for UI and other consumers
- **`readTopicContent(filename)`** — exported helper that reads a topic file with frontmatter stripped, used by the detail view
- **`updateFrontmatterLastUpdated()`** — exported helper that updates or inserts `last_updated` in YAML frontmatter

## [0.0.1] - 2026-08-06

Initial port of [openclaude-memory](https://github.com/linellazatin/openclaude-memory) from opencode to pi coding agent.

### What's included (for pi)

- `write_memory`, `remove_memory`, `pin_memory` tools registered via `pi.registerTool()` with typebox schemas (replaces opencode's `tool` hook + zod)
- `before_agent_start` hook injects `MEMORY.md` + rendered rules into the system prompt once per user prompt, throttled by `inject_every_n_turns` (default: 5)
- `session_before_compact` hook resets injection state so the first prompt after compaction always re-injects
- `/memory` command registered via `pi.registerCommand()` with four branches: show index, store, pin/unpin, remove
- `skills/memory/SKILL.md` with pi Agent Skills frontmatter
- `RULES.jsonc` replaces `RULES.md` — structured JSON with `//` comment support; rule arrays rendered to markdown at injection time (no token overhead vs the old markdown file)
- Storage path: `~/.pi/agent/memory/` (respects `PI_CODING_AGENT_DIR`)
- 34 smoke tests, zero framework, plain `node test.mjs`

### Added (for pi)

- **`overwrite` parameter on `write_memory`** — `overwrite: true` replaces the full topic body in-place (frontmatter preserved, `last_updated` refreshed). Use for state entries like hardware specs, config, and user preferences. Default (`false`) appends under a `## YYYY-MM-DD` date heading as before.
- **Interactive `/memory` browser** — `/memory` with no args now opens a navigable overlay instead of a plain-text table:
  - List view: all topics with date and pin/stale status; `↑↓` to navigate, `enter` to open detail, `p` to pin/unpin in-place, `esc` to exit
  - Detail view: full Markdown-rendered topic body, metadata (summary, date, pin/stale), and action list (Pin/Unpin, Remove, Back); `p` hotkey for pin/unpin; any action or `esc` returns to the list
- **`last_updated` in topic frontmatter** — every topic file now tracks both `created` and `last_updated`, both as full ISO 8601 datetime strings with host timezone offset (e.g. `2026-08-07T01:15:30+08:00`)
- **Full datetime in index entries** — `MEMORY.md` index stamps use the same full ISO 8601 format; old date-only entries remain readable (the stale regex handles both formats)
- **`promptSnippet` and `promptGuidelines` on `write_memory`** — the tool now appears in pi's "Available tools" section every turn and carries two guideline bullets in the "Guidelines" section, independent of `inject_every_n_turns`. This closes the gap where the model had no reminder to persist on turns between injections
- **`session_start` hook** — bootstraps `~/.pi/agent/memory/` directory, `MEMORY.md`, and `RULES.jsonc` on extension load; also resets injection state (`_injectedOnce`, `_turnCount`) for clean per-session behavior. Previously files were only created on the first user prompt, making upfront customisation of `RULES.jsonc` impossible
- **`readIndexEntries()`** — exported helper that returns structured entry objects `{name, filename, date, summary, pinned, stale}` for UI and other consumers
- **`readTopicContent(filename)`** — exported helper that reads a topic file with frontmatter stripped, used by the detail view
- **`updateFrontmatterLastUpdated()`** — exported helper that updates or inserts `last_updated` in YAML frontmatter
