---
name: memory
description: "Read and write global persistent memory across pi sessions"
---

# Global Memory

Global memory persists across all pi sessions. It lives at:

```
~/.pi/agent/memory/          # or ~/.agents/memory/ if shared_dir: true
├── MEMORY.md              # index — injected into every session automatically
└── <topic>.md             # detail files — read on-demand

~/.pi/agent/memory.jsonc    # persist rules + config — always per-tool, never shared
~/.pi/agent/HANDOFF.md      # compaction handoff entries (auto-managed, always local)
```

`HANDOFF.md` holds one dated entry per threshold compaction (capped at `handoff_keep`, default 3) and is injected into context after compaction. Never write to or edit it by hand — use `write_memory` for durable facts.

## Available tools

The extension registers three native tools. Use these instead of raw Write/Edit tools for all memory operations — they handle file format, frontmatter, and index maintenance automatically.

| Tool | Args | What it does |
|---|---|---|
| `write_memory` | `topic`, `content`, `summary`, `pin?`, `mode?` | Creates or appends/replaces a topic file; upserts MEMORY.md index entry |
| `remove_memory` | `topic` | Removes the index entry (refuses if pinned); topic file preserved |
| `pin_memory` | `topic`, `pin` (bool) | Pins or unpins an index entry |

## Reading memory

`MEMORY.md` is injected into your system prompt on the first user prompt of each session, and every `inject_every_n_turns` user prompts thereafter (default: 5; set to 1 in `memory.jsonc` for every-prompt injection). Custom-message runs triggered by extensions do not advance this interval or consume compaction handoffs. Compaction resets the interval: the first prompt of any session, including the first prompt after compaction, always re-injects. On skipped turns the index is absent from context — read it directly when you need it.

If `## Global Memory` is not in your current context, read the index file directly. The path depends on `shared_dir` in `memory.jsonc`:

```
Local (default):      Read ~/.pi/agent/memory/MEMORY.md
shared_dir: true:  Read ~/.agents/memory/MEMORY.md
```

When `shared_dir` is `true`, index and topic files live in `~/.agents/memory/` and are visible to other tools using the same on-disk layout — do not persist ephemeral or private data there. `memory.jsonc` and `HANDOFF.md` always stay in pi's agent directory regardless of `shared_dir`.

## Memory Types

When calling `write_memory`, assign the topic to one of four categories. Types are an organizing convention — the plugin does not enforce them and does not write a `type:` frontmatter field automatically.

| Type | What it stores | When to save | Body structure |
|---|---|---|---|
| `user` | Who the user is: role, expertise, preferences, tools, goals | When you learn something about the user that should change how you work with them in future sessions | Plain prose |
| `feedback` | How to approach work — corrections AND validated approaches | When corrected ("don't do X") OR when something non-obvious works well ("yes, keep doing that") | Rule → **Why:** → **How to apply:** |
| `project` | Ongoing work, decisions, constraints, deadlines | When you learn a non-obvious constraint, decision, or stakeholder requirement | Fact → **Why:** → **How to apply:** |
| `reference` | Pointers to external systems | When you learn where information lives (repos, boards, dashboards, channels, issue trackers) | Plain prose |

For `feedback` and `project` types, structure the body like this:

```
Rule or fact statement.

**Why:** The incident or preference that prompted this.
**How to apply:** When it kicks in and edge-case guidance.
```

## When to save

Save **proactively** — without being asked — when you learn any of the following mid-session:

- Something about the user that should change how you work with them in future sessions (`user` type)
- An approach was corrected or a non-obvious approach was confirmed (`feedback` type)
- A non-obvious project constraint, decision, or deadline emerged (`project` type)
- You learned where something lives in an external system (`reference` type)

Do not save:
- Code patterns derivable from the codebase or git history
- Debugging fix recipes (the fix is in the commit, not in memory)
- Ephemeral task state that won't apply next session
- Things already documented in `AGENTS.md` / `CLAUDE.md`
- Large code blocks — summarize or link to the file path instead

## Writing memory

Always use `write_memory` — never edit `MEMORY.md` or topic files directly. Topics must be non-empty, produce a filename slug, and cannot contain newlines or Markdown link delimiters (`[`, `]`, `(`, `)`). Summaries are normalized to one line and capped at 500 characters. The tool:
- Creates a topic file with YAML frontmatter on first write
- On subsequent writes: appends under a dated heading (`mode: "append"`, default) or replaces the full body (`mode: "replace"`)
- Upserts the `MEMORY.md` index entry with the correct date and summary
- Runs index maintenance (orphan removal, deduplication, stale stamping) after every write

**`mode: "replace"`**: use for current state that supersedes the old body. Both modes refresh `name`, `description`, and `last_updated`, preserving `created` and unrelated fields. A new topic reuses an unindexed file only if its frontmatter name matches; unrelated slug owners receive separate numeric filenames.

**`mode: "append"` (default)** — the topic is a log of discoveries, fixes, or incremental notes. Pass only the new fact or delta as `content`. Each entry is preserved with its date.

**Pin-preservation**: passing `pin: false` to `write_memory` on an already-pinned entry does NOT unpin it — the existing `[pin]` is preserved. Use `pin_memory({ topic, pin: false })` to explicitly unpin.

## Known failure modes

- **Pinned entry resists removal** — `remove_memory` (or the browser's `[r]` hotkey) refuses a pinned entry. Unpin it first with `pin_memory({ topic, pin: false })` (or `/memory unpin <topic>`), then remove.
- **Invalid topic or summary** — topics must be non-blank, produce a filename slug, and contain no newlines or Markdown link characters; the summary is required, normalized to one line, and capped at 500 characters. `last-session-recap` and `memory`/`MEMORY.md` are reserved names that cannot be written.
- **Ambiguous match** — a remove/pin query that matches more than one entry is refused and the result names the matches. Pass the exact topic name or a narrower query.
- **No match** — nothing by that name or filename exists. Check the spelling and pass the exact topic name; when in doubt, read the index first.
- **Busy result** — another tool or process holds the memory lock (a message says the memory store is busy). This is transient: wait a moment and retry rather than bypassing the lock.

## Freshness verification

Before acting on anything named in a memory — a file path, function name, config flag, or external URL — verify it still exists:

- **File path** → `Read` or `Glob` to confirm the file is there
- **Function or symbol** → `grep` for the name in the codebase
- **Config key or flag** → check the relevant config file

A memory that names a specific file or function is a claim made when it was written. It may have been renamed, removed, or never merged. Trust what you observe now over what the memory says. If the named thing is gone, update or remove the memory.

## Cross-linking

In a topic file body, use `[[slug]]` to reference a related memory:

```
See also: [[postgresql-setup]], [[homelab-hardware-specs]]
```

Where `slug` is the topic's filename without `.md`. A `[[slug]]` that doesn't match an existing file yet is valid — it marks something worth writing later.

## Index format

Each entry in `MEMORY.md` follows this format:

```
- [Topic Name](filename.md) [pin] 2026-08-07T13:15:30+08:00 [stale?] -- one-line summary
```

The date stamp is a full ISO 8601 datetime with the host timezone offset; legacy date-only stamps (`YYYY-MM-DD`) remain readable.

- `[pin]` — entry will never be a removal candidate and never flagged as stale
- `[stale?]` — entry has not been updated in over `stale_after_days` days (default: 180)
- Both tokens are optional; dates and filenames are managed by the extension

## Stale entries

The extension stamps `[stale?]` on index entries whose last update is older than `stale_after_days` (default 180, configurable in `memory.jsonc`). The flag appears in the index line, right after the timestamp:

```
- [Topic Name](file.md) 2025-11-01T10:30:00+08:00 [stale?] -- summary
```

`[stale?]` is a candidate signal, not a deletion order.

**Self-healing**: when you call `write_memory` on a stale topic, the extension updates the date and removes `[stale?]` automatically during the next index maintenance pass.

**Pinned entries are never flagged** regardless of age.

**Entries with no date** are never flagged — treated as legacy entries.

When you see `[stale?]` entries:
- Ask the user if the topic is still relevant
- Call `write_memory` to refresh it (flag disappears automatically)
- Call `remove_memory` to delete the index entry if clearly obsolete

## When the cap is hit

If the injected `## Global Memory` block contains a truncation warning (`memory truncated`), the index has exceeded the configured line limit (default: 300 lines) or the 50 KB hard byte cap and must be trimmed. The extension reads only the first 50 KB of an oversized index; topic previews and body searches use the same 50 KB ceiling. Steps:

1. Read `MEMORY.md` in full to assess all entries.
2. Identify candidates for removal in this order:
   - **Skip immediately**: any entry with `[pin]` — never a removal candidate
   - **Maintenance**: updates clean missing files and duplicate filenames. Do not use `remove_memory` merely to discard one duplicate record; it removes topic discoverability, not just a duplicate line.
   - **Remove only if clearly obsolete**: topic was session-specific and no longer applies; topic is fully superseded by a newer broader entry. When in doubt, keep it. Use `remove_memory`.
   - **`[stale?]` entries**: review first — highest priority candidates.
3. If all entries are still valid but the count is high, consolidate: merge two closely related topic files into one via `write_memory`, then `remove_memory` the redundant entry.
4. Topic file content is never deleted — only index lines are removed.
5. Re-read `MEMORY.md` after trimming to confirm it is under the configured limit.

## `/memory` command (user-invoked)

The user can run `/memory` from the prompt — it is not a tool the agent calls itself. The command surface:

| Command | What it does |
|---|---|
| `/memory` | Opens the interactive browser: arrow keys to navigate (the list wraps at both ends), `enter` to view topic content (capped at 6 preview lines), `[p]` to pin/unpin the highlighted entry, `[r]` to remove it (with a confirmation prompt), `esc` to exit |
| `/memory <text>` | Stores `<text>` as a new topic via `write_memory` (queued as a follow-up while the agent is busy) |
| `/memory search <query>` | Opens the same browser pre-filtered to matches — index name/filename/summary plus topic-file bodies of indexed entries (unindexed files are excluded). Query must not be blank |
| `/memory pin <topic>` / `/memory unpin <topic>` | Pins or unpins a named entry; alternatively use the browser's `[p]` hotkey |
| `/memory remove <topic>` | Removes the matching entry after a confirmation prompt (refused if pinned — unpin first) |
| `/memory consolidate` | Instructs the agent to scan the current conversation and call `write_memory` for each undocumented fact, decision, discovery, or config detail that belongs in memory under the current `memory.jsonc` rules — use at natural session breakpoints. `consolidate_on_compact: true` in `memory.jsonc` runs it automatically after threshold compaction (it also stores pi's compaction summary as the next `HANDOFF.md` orientation entry) |

In the browser, pin/remove act on the highlighted entry and resolve it by exact filename, so similarly-named entries are never confused.

## Persist rules

Your persist rules are in `~/.pi/agent/memory.jsonc` and are injected into your context under `## Memory Rules` on the first prompt of each session and every `inject_every_n_turns` prompts thereafter.

If no `## Memory Rules` block is in your context, read `~/.pi/agent/memory.jsonc` directly.

## Editing memory.jsonc

`memory.jsonc` is a JSON file with comment support (`//` line comments are valid). If upgrading from an older version, the legacy `~/.pi/agent/memory/RULES.jsonc` is read as a fallback, backed up to `RULES.jsonc.bak` alongside it, and copied forward automatically — nothing legacy is deleted or moved. Example:

```jsonc
{
  // What to always persist
  "always_persist": [
    "Any issue solved or fixed",
    "User preferences explicitly stated by the user",
    "Server or infrastructure configuration discovered or changed",
    "Reusable commands or workflows identified",
    "Hardware, model, or environment facts learned"
  ],
  "never_persist": [
    "Code patterns derivable from the codebase or git history",
    "Debugging fix recipes — the fix is in the commit, not in memory",
    "Ephemeral task state that won't apply next session",
    "Things already documented in AGENTS.md or CLAUDE.md",
    "Large code blocks — summarize or link to the file path instead"
  ],
  "always_ask": [
    "Credentials, tokens, API keys",
    "Personal data",
    "Anything the user marks as private or ephemeral"
  ],
  // max_lines: valid range 50–1000
  "max_lines": 300,
  // stale_after_days: 0 = disable age flagging
  "stale_after_days": 180,
  // inject_every_n_turns: 1 = inject on every user prompt
  "inject_every_n_turns": 5,
  // handoff_keep: number of compaction handoff entries to retain; 0 = disable
  "handoff_keep": 3,
  // auto_resume_after_threshold_compaction: send "Continue." after threshold compaction
  "auto_resume_after_threshold_compaction": false,
  // consolidate_on_compact: run /memory consolidate after threshold compaction; false = off
  "consolidate_on_compact": false,
  // shared_dir: redirect the memory index and topic files to ~/.agents/memory/, shared across
  // tools using the same on-disk format. Does not affect where this config file lives. false = off
  "shared_dir": false
}
```

Config scalars are consumed by the extension and never injected into the system prompt. Changes take effect on the next user prompt — no reload required.

Missing-index reads do not create files. Busy results are transient — retry after a moment. Rejected writes leave existing entries and files untouched, and topic files survive removal (only the index line is removed). Detailed operation mechanics (locks, rollback, carry-over) live in `docs/architecture.md`.
