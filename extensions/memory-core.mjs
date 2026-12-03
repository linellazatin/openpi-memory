/**
 * memory-core.mjs
 *
 * Platform-agnostic memory logic. No pi imports — importable by both the
 * extension (via jiti) and the smoke test (plain node).
 *
 * Storage paths respect two env overrides (both set before importing this module):
 *   PI_CODING_AGENT_DIR    — pi's own config-dir override (fixed at load time).
 *   PI_SHARED_MEMORY_HOME  — override for the shared-dir home root (test isolation only;
 *                            defaults to the real os.homedir()).
 *
 * The memory index/topic-file directory is NOT fixed at load time — it depends on the
 * `shared_dir` flag inside memory.jsonc, so it is resolved fresh via getMemoryDir() on
 * every call. MEMORY_RULES (config path) and HANDOFF_FILE are fixed, pi-specific paths
 * that never move regardless of shared_dir.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

// --- Storage paths ---

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), '.pi', 'agent');
const SHARED_HOME_DIR = process.env.PI_SHARED_MEMORY_HOME ?? os.homedir();

// Legacy/default: index + topic files live in the legacy memory directory.
const LEGACY_MEMORY_DIR = path.join(AGENT_DIR, 'memory');
// Shared: index + topic files move here when shared_dir: true, so other tools
// (e.g. openclaude-memory/opencode) reading the same format can see them too.
const SHARED_MEMORY_DIR = path.join(SHARED_HOME_DIR, '.agents', 'memory');

// Config file: renamed from RULES.jsonc, relocated one level up out of memory/.
// Fixed, pi-specific — never affected by shared_dir.
export const MEMORY_RULES = path.join(AGENT_DIR, 'memory.jsonc');
const LEGACY_MEMORY_RULES = path.join(LEGACY_MEMORY_DIR, 'RULES.jsonc');
const LEGACY_MEMORY_RULES_BACKUP = path.join(LEGACY_MEMORY_DIR, 'RULES.jsonc.bak');

// HANDOFF.md is a pi-only compaction artifact — always local, sibling of memory.jsonc.
export const HANDOFF_FILE = path.join(AGENT_DIR, 'HANDOFF.md');


// --- Constants ---

export const MAX_LINES = 300;
export const MAX_BYTES = 50 * 1024;
export const DEFAULT_STALE_DAYS     = 180;
export const DEFAULT_INJECT_INTERVAL = 5;
export const DEFAULT_HANDOFF_KEEP   = 3;
export const DEFAULT_AUTO_RESUME_AFTER_THRESHOLD = false;
export const DEFAULT_CONSOLIDATE_ON_COMPACT = false;
export const DEFAULT_SHARED_DIR = false;
const LOCK_STALE_MS = 10 * 1000;
const LOCK_STALE_HARD_MS = 60 * 1000;
const LOCK_SHARED_TIMEOUT_MS = 2 * 1000;
const LOCK_RETRY_DELAY_MS = 1000;
const LOCK_BUSY_MESSAGE = 'Error: memory store is busy (another tool or process holds the lock) — please retry in a moment.';
let _carryOverChecked = false; // guard: run carry-over at most once per process
const CARRY_OVER_SENTINEL = path.join(LEGACY_MEMORY_DIR, '.shared-dir-migrated');

// Diagnostics for best-effort catch blocks. These paths deliberately never throw (a broken
// config or unreadable index must never break the host session), but silent failure left
// users with no trail. console.error routes to pi's stderr/debug log. _lastParseErr dedups
// the parseRules path, which runs on every turn — a persistently-broken config would
// otherwise log identically on every call.
let _lastParseErr = '';
function logDiag(context, err) {
  const msg = err && err.message ? err.message : String(err);
  console.error(`[openpi-memory] ${context}: ${msg}`);
}

// Single source of truth for parseRules()' fallback values — used both when a field is
// missing/invalid in memory.jsonc and when the whole file fails to read/parse.
const DEFAULT_RULES = {
  alwaysPersist: [],
  neverPersist: [],
  alwaysAsk: [],
  maxLines: MAX_LINES,
  staleAfterDays: DEFAULT_STALE_DAYS,
  injectEveryNTurns: DEFAULT_INJECT_INTERVAL,
  handoffKeep: DEFAULT_HANDOFF_KEEP,
  autoResumeAfterThreshold: DEFAULT_AUTO_RESUME_AFTER_THRESHOLD,
  consolidateOnCompact: DEFAULT_CONSOLIDATE_ON_COMPACT,
  sharedDir: DEFAULT_SHARED_DIR,
};

/**
 * Consolidation is policy-driven: what to persist is defined by the user's memory.jsonc rules
 * (rendered via renderRulesToMarkdown), not by a second hard-coded policy baked into this prompt.
 * The retired last-session-recap topic is explicitly prohibited here (and hard-blocked at the
 * write seam); automatic compaction orientation is managed by the extension in HANDOFF.md.
 */
function consolidationInstruction(rulesMarkdown) {
  const rulesBlock = rulesMarkdown ? `\n\n${rulesMarkdown}` : '';
  return `persist only what belongs in long-term memory under these current Memory Rules:${rulesBlock}

For each item worth keeping, call write_memory with an appropriate topic, content, summary, and mode. Skip anything already in the ## Global Memory index, anything ephemeral or session-specific, and large code blocks (summarize or reference the file path instead). Combine closely related session facts into one topic where that keeps the entry clear.

Do not write a session recap, and do not write a topic whose slug is "last-session-recap" — that mechanism has been retired; automatic compaction orientation is managed in HANDOFF.md.`;
}

/**
 * Prompt for manual /memory consolidate: scans the live conversation. Rules-driven.
 */
export function buildConsolidationPrompt(rulesMarkdown) {
  return `Review our conversation history and ${consolidationInstruction(rulesMarkdown)}`;
}

/**
 * Prompt for automatic threshold-compaction consolidation. Uses pi's already-generated
 * compaction summary instead of a full-history scan. Rules-driven.
 */
export function buildCompactionConsolidationPrompt(summary, rulesMarkdown) {
  return `The following is the session summary pi just generated during compaction:\n\n${summary}\n\nReview this summary and ${consolidationInstruction(rulesMarkdown)}`;
}

// --- Initial file content ---

export const INITIAL_MEMORY = '# Memory Index\n\n';

export const INITIAL_RULES_JSONC = `{
  // What to always persist
  "always_persist": [
    "Any issue solved or fixed",
    "User preferences explicitly stated by the user",
    "Server or infrastructure configuration discovered or changed",
    "Reusable commands or workflows identified",
    "Hardware, model, or environment facts learned"
  ],
  // What to never persist
  "never_persist": [
    "Code patterns derivable from the codebase or git history",
    "Debugging fix recipes — the fix is in the commit, not in memory",
    "Ephemeral task state that won't apply next session",
    "Things already documented in AGENTS.md or CLAUDE.md",
    "Large code blocks — summarize or link to the file path instead"
  ],
  // Always ask before persisting these (non-overridable)
  "always_ask": [
    "Credentials, tokens, API keys",
    "Personal data",
    "Anything the user marks as private or ephemeral"
  ],
  // max_lines: valid range 50–1000
  "max_lines": 300,
  // stale_after_days: 0 = disable age flagging
  "stale_after_days": 180,
  // inject_every_n_turns: re-inject memory every N user prompts; 1 = every prompt
  "inject_every_n_turns": 5,
  // handoff_keep: number of past compaction handoffs to retain in HANDOFF.md; 0 = disable
  "handoff_keep": 3,
  // auto_resume_after_threshold_compaction: send "Continue." after threshold compaction; false = off
  "auto_resume_after_threshold_compaction": false,
  // consolidate_on_compact: run /memory consolidate after threshold compaction instead of plain "Continue."; false = off
  "consolidate_on_compact": false,
  // shared_dir: redirect the memory INDEX and TOPIC FILES to ~/.agents/memory/, a location
  // shared across tools (e.g. openclaude-memory/opencode). Does NOT affect where this config
  // file itself lives — config always stays per-tool. false = keep the current per-tool location.
  "shared_dir": false
}
`;

// --- Directory resolution ---

/**
 * One-time merge carry-over: when shared_dir first resolves true, merge local index + topic
 * files into the shared directory. If the shared dir already has content (written by another
 * tool), missing entries are appended and missing topic files are copied — never overwriting
 * what's already there. Filename collisions with differing content are resolved by a -opim
 * suffix. Runs at most once per process, gated by _carryOverChecked.
 */
function maybeCarryOverLocalMemory() {
  if (_carryOverChecked) return;
  if (fs.existsSync(CARRY_OVER_SENTINEL)) { _carryOverChecked = true; return; }
  if (!fs.existsSync(path.join(LEGACY_MEMORY_DIR, 'MEMORY.md'))) return;
  try {
    const localLock = path.join(LEGACY_MEMORY_DIR, '.lock');
    const localToken = tryAcquireLock(localLock);
    if (!localToken) return;
    try {
      fs.mkdirSync(SHARED_MEMORY_DIR, { recursive: true });
      const lockPath = path.join(SHARED_MEMORY_DIR, '.lock');
      const token = tryAcquireLock(lockPath);
      if (!token) return; // another shared writer owns the store; retry on a later call
      try {
        mergeLocalIntoSharedDir(SHARED_MEMORY_DIR);
        atomicWriteFileSync(CARRY_OVER_SENTINEL, '');
        _carryOverChecked = true;
      } finally {
        releaseLock(lockPath, token);
      }
    } finally { releaseLock(localLock, localToken); }
  } catch (err) {
    // best-effort — carry-over failure must never break normal operation, but log the trail
    logDiag('shared_dir carry-over failed', err);
  }
}

// Merge local MEMORY.md entries and topic files into sharedDir.
// Appends only entries whose topic file is absent in the shared dir (by content or name).
// Never modifies or deletes anything already present in sharedDir.
function mergeLocalIntoSharedDir(sharedDir) {
  const sharedIndexPath = path.join(sharedDir, 'MEMORY.md');
  const sharedRaw = fs.existsSync(sharedIndexPath)
    ? readStoreFileSync(sharedIndexPath)
    : INITIAL_MEMORY;
  const sharedFilesOnDisk = new Set(fs.readdirSync(sharedDir));
  const sharedIndexed = new Set(sharedRaw.split('\n').map(parseIndexLine).filter(Boolean).map(entry => entry.filename));

  const localLines = readStoreFileSync(path.join(LEGACY_MEMORY_DIR, 'MEMORY.md')).split('\n');
  const removed = new Set([...readRemovedList(LEGACY_MEMORY_DIR), ...readRemovedList(sharedDir)]);
  const toAppend = [];

  for (const line of localLines) {
    const parsed = parseIndexLine(line);
    if (!parsed) continue; // headers/blanks — destination keeps its own structure
    if (removed.has(parsed.filename)) continue;
    const srcPath = path.join(LEGACY_MEMORY_DIR, parsed.filename);
    if (!isRegularFile(srcPath)) continue; // orphaned or unsafe local entry — skip

    const destName = resolveDestName(srcPath, sharedDir, parsed.filename, sharedFilesOnDisk);
    if (removed.has(destName)) continue;
    if (!sharedFilesOnDisk.has(destName)) {
      atomicWriteFileSync(path.join(sharedDir, destName), readStoreFileSync(srcPath));
      sharedFilesOnDisk.add(destName);
    }
    if (!sharedIndexed.has(destName)) {
      toAppend.push(line.replace(`](${parsed.filename})`, `](${destName})`));
      sharedIndexed.add(destName);
    }
  }

  if (toAppend.length) {
    const merged = sharedRaw.trimEnd() + '\n' + toAppend.join('\n') + '\n';
    atomicWriteFileSync(sharedIndexPath, merged);
  } else if (!fs.existsSync(sharedIndexPath)) {
    atomicWriteFileSync(sharedIndexPath, sharedRaw); // shared dir is empty and local had no valid entries
  }
}

// Decide where a local topic file lands in sharedDir.
// Returns the destination filename. Identical content retains its existing name so a
// missing shared index entry can still be restored without copying the file.
function resolveDestName(srcPath, sharedDir, filename, sharedFilesOnDisk) {
  const originalDest = path.join(sharedDir, filename);
  if (!sharedFilesOnDisk.has(filename)) return filename; // no collision

  if (filesEqual(srcPath, originalDest)) return filename; // already there, identical

  const suffixed = filename.replace(/\.md$/, '-opim.md');
  const suffixedDest = path.join(sharedDir, suffixed);
  if (!sharedFilesOnDisk.has(suffixed)) return suffixed;
  if (filesEqual(srcPath, suffixedDest)) return suffixed; // already migrated in a prior run

  // Exceedingly rare: both slots taken by different content — bump a counter.
  let n = 2, candidate;
  do { candidate = filename.replace(/\.md$/, `-opim-${n}.md`); n++; }
  while (sharedFilesOnDisk.has(candidate) && !filesEqual(srcPath, path.join(sharedDir, candidate)));
  return candidate;
}

function isSafeTopicFilename(filename) {
  const lower = typeof filename === 'string' ? filename.toLowerCase() : '';
  return lower.endsWith('.md') && lower !== 'memory.md' && !filename.startsWith('.') &&
    !/[\\/\[\]\(\)\x00-\x1f\x7f]/.test(filename) && !filename.includes('..');
}

function isRegularFile(filePath) {
  try { return fs.lstatSync(filePath).isFile(); } catch { return false; }
}

function filesEqual(pathA, pathB) {
  return isRegularFile(pathA) && isRegularFile(pathB) &&
    readStoreFileSync(pathA) === readStoreFileSync(pathB);
}

// Test-only: reset the carry-over guard to simulate a fresh process start.
export function _resetCarryOver() {
  _carryOverChecked = false;
  try { fs.unlinkSync(CARRY_OVER_SENTINEL); } catch { /* not present is fine */ }
}

/**
 * Resolve the active memory directory (index + topic files) based on the shared_dir config
 * flag. MEMORY_RULES (config path) and HANDOFF_FILE are NOT affected by this — only the
 * index/topic-file location moves.
 */
export function getMemoryDir() {
  const { sharedDir } = parseRules();
  if (sharedDir) {
    maybeCarryOverLocalMemory();
    return SHARED_MEMORY_DIR;
  }
  return LEGACY_MEMORY_DIR;
}

export function getMemoryIndex() {
  return path.join(getMemoryDir(), 'MEMORY.md');
}



/**
 * Write a file atomically: write to a temp file in the same directory, then rename over the
 * target. fs.renameSync is atomic on the same filesystem, so readers never observe a partial
 * write even if the process crashes or the write races with another writer.
 */
function atomicWriteFileSync(filePath, content, { exclusive = false } = {}) {
  if (!exclusive) assertWritableFile(filePath);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    const fd = fs.openSync(tmpPath, 'wx', 0o600);
    try { fs.writeFileSync(fd, content, 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (!exclusive) assertWritableFile(filePath);
    if (exclusive) fs.linkSync(tmpPath, filePath);
    else fs.renameSync(tmpPath, filePath);
  } finally {
    try { fs.unlinkSync(tmpPath); } catch (err) { if (err.code !== 'ENOENT') throw err; }
  }
}

function assertWritableFile(filePath) {
  try { if (!fs.lstatSync(filePath).isFile()) throw new Error(`Unsafe non-regular file: ${filePath}`); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
}

function removedListPath(memoryDir) {
  return path.join(memoryDir, '.ocl-removed');
}

function readStoreFileSync(filePath, { followSymlinks = false } = {}) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (followSymlinks ? 0 : (fs.constants.O_NOFOLLOW || 0));
  const fd = fs.openSync(filePath, flags);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error(`Unsafe non-regular file: ${filePath}`);
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}

function readRemovedList(memoryDir) {
  try {
    return new Set(readStoreFileSync(removedListPath(memoryDir)).split('\n')
      .filter(isSafeTopicFilename));
  } catch (err) { if (err.code === 'ENOENT') return new Set(); throw err; }
}

function addToRemovedList(memoryDir, filename) {
  const removed = readRemovedList(memoryDir);
  if (removed.has(filename)) return;
  removed.add(filename);
  atomicWriteFileSync(removedListPath(memoryDir), [...removed].join('\n') + '\n');
}

function removeFromRemovedList(memoryDir, filename) {
  const removed = readRemovedList(memoryDir);
  if (!removed.delete(filename)) return;
  atomicWriteFileSync(removedListPath(memoryDir), removed.size ? [...removed].join('\n') + '\n' : '');
}

// Read no more than maxBytes, checking size before allocating file contents. The final UTF-8
// character may be incomplete when truncating; that harmless replacement character is preferable
// to synchronously loading an unbounded shared-memory file into pi's process.
function readTextPrefixSync(filePath, maxBytes, fromEnd = false) {
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Unsafe non-regular file: ${filePath}`);
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes));
    const position = fromEnd ? Math.max(0, stat.size - maxBytes) : 0;
    const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, position);
    let start = 0;
    if (position > 0) while (start < bytesRead && (buffer[start] & 0xc0) === 0x80) start++;
    return { text: buffer.subarray(start, bytesRead).toString('utf8'), truncated: stat.size > maxBytes };
  } finally {
    fs.closeSync(fd);
  }
}

// --- Config (memory.jsonc) ---

// Strip `//` line comments and trailing commas from JSONC, without misinterpreting
// `//` or `,]`/`,}` sequences that appear inside string literals (e.g. a rule value
// containing a URL like "https://example.com" would otherwise be truncated mid-string,
// producing invalid JSON and silently resetting the whole config to defaults).
function stripJsonc(raw) {
  return stripTrailingCommas(stripLineComments(raw));
}

function stripLineComments(raw) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === '/' && raw[i + 1] === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    out += c;
  }
  return out;
}

function stripTrailingCommas(json) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === ',') {
      let j = i + 1;
      while (j < json.length && /\s/.test(json[j])) j++;
      if (json[j] === '}' || json[j] === ']') continue; // drop trailing comma
    }
    out += c;
  }
  return out;
}

/**
 * Read and parse memory.jsonc. Creates the file with defaults if missing.
 * If the legacy RULES.jsonc (under the old memory/ dir) exists but memory.jsonc does not,
 * back it up (RULES.jsonc.bak) and copy its content forward — the legacy file is never
 * deleted or moved.
 * Strips // line comments and trailing commas before JSON.parse, string-literal-aware
 * (so a rule value containing "//" inside quotes, e.g. a URL, is left untouched).
 * Clamps all scalar values to valid ranges.
 */
export function parseRules() {
  try {
    if (!fs.existsSync(MEMORY_RULES)) {
      fs.mkdirSync(AGENT_DIR, { recursive: true });
      const legacy = fs.existsSync(LEGACY_MEMORY_RULES);
      const content = legacy ? readStoreFileSync(LEGACY_MEMORY_RULES, { followSymlinks: true }) : INITIAL_RULES_JSONC;
      if (legacy) {
        // Same rationale as the shared_dir carry-over backup: this copy never touches
        // LEGACY_MEMORY_RULES, so the backup isn't strictly needed to prevent data loss here —
        // it's a deliberate safety net against a future code change, kept intentionally.
        if (!fs.existsSync(LEGACY_MEMORY_RULES_BACKUP)) {
          try { atomicWriteFileSync(LEGACY_MEMORY_RULES_BACKUP, content, { exclusive: true }); }
          catch (err) { if (err.code !== 'EEXIST') throw err; }
        }
      }
      try { atomicWriteFileSync(MEMORY_RULES, content, { exclusive: true }); }
      catch (err) { if (err.code !== 'EEXIST') throw err; }
    }
    const raw = readStoreFileSync(MEMORY_RULES, { followSymlinks: true });
    const stripped = stripJsonc(raw);
    const obj = JSON.parse(stripped);
    // A non-object root (array/string/number) would otherwise fall through every field
    // check to defaults without throwing, hiding the misconfiguration — route it through
    // the same once-per-distinct-error diagnostic as a parse failure.
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj))
      throw new Error('memory.jsonc root must be a JSON object');

    return {
      alwaysPersist: Array.isArray(obj.always_persist) ? obj.always_persist : DEFAULT_RULES.alwaysPersist,
      neverPersist:  Array.isArray(obj.never_persist)  ? obj.never_persist  : DEFAULT_RULES.neverPersist,
      alwaysAsk:     Array.isArray(obj.always_ask)     ? obj.always_ask     : DEFAULT_RULES.alwaysAsk,
      maxLines:          Math.min(1000, Math.max(50,  typeof obj.max_lines           === 'number' ? obj.max_lines           : DEFAULT_RULES.maxLines)),
      staleAfterDays:    Math.max(0,               typeof obj.stale_after_days     === 'number' ? obj.stale_after_days     : DEFAULT_RULES.staleAfterDays),
      injectEveryNTurns: Math.max(1,               typeof obj.inject_every_n_turns  === 'number' ? obj.inject_every_n_turns  : DEFAULT_RULES.injectEveryNTurns),
      handoffKeep:       Math.max(0,               typeof obj.handoff_keep          === 'number' ? obj.handoff_keep          : DEFAULT_RULES.handoffKeep),
      autoResumeAfterThreshold: typeof obj.auto_resume_after_threshold_compaction === 'boolean' ? obj.auto_resume_after_threshold_compaction : DEFAULT_RULES.autoResumeAfterThreshold,
      consolidateOnCompact: typeof obj.consolidate_on_compact === 'boolean' ? obj.consolidate_on_compact : DEFAULT_RULES.consolidateOnCompact,
      sharedDir: typeof obj.shared_dir === 'boolean' ? obj.shared_dir : DEFAULT_RULES.sharedDir,
    };
  } catch (err) {
    // Broken/unparseable config must never break the session, but surface it once per distinct
    // error so a silent full reset to defaults leaves a trail (e.g. a stray syntax error).
    const msg = err && err.message ? err.message : String(err);
    if (msg !== _lastParseErr) {
      _lastParseErr = msg;
      logDiag('memory.jsonc parse failed, using defaults', err);
    }
    return { ...DEFAULT_RULES };
  }
}

/**
 * Render parsed rules to markdown for system prompt injection.
 * Config scalars (max_lines, stale_after_days, inject_every_n_turns, handoff_keep, auto_resume_after_threshold_compaction, consolidate_on_compact, shared_dir) are
 * never rendered — they are consumed by the extension, not the LLM.
 */
export function renderRulesToMarkdown(rules) {
  const parts = [];

  if (rules.alwaysPersist.length > 0) {
    parts.push('## Always persist\n' + rules.alwaysPersist.map(s => `- ${s}`).join('\n'));
  }
  if (rules.neverPersist.length > 0) {
    parts.push('## Never persist\n' + rules.neverPersist.map(s => `- ${s}`).join('\n'));
  }
  if (rules.alwaysAsk.length > 0) {
    parts.push('## Always ask before persisting\n' + rules.alwaysAsk.map(s => `- ${s}`).join('\n'));
  }

  return parts.join('\n\n');
}

// --- Compaction handoff ---

/**
 * Detect whether handoff content suggests an incomplete task.
 * Looks for keywords indicating continuation needs.
 */
export function detectIncompleteTask(handoffText) {
  const lower = handoffText.toLowerCase();
  const keywords = [
    /\bneed to\b/i,
    /\bwaiting for\b/i,
    /\bnext step\b/i,
    /\bpending\b/i,
    /\bnot done\b/i,
    /\bincomplete\b/i,
    /\bunfinished\b/i,
  ];
  for (const kw of keywords) {
    if (kw.test(lower)) return true;
  }
  return false;
}

/**
 * Pure decision function for what to do after a threshold compaction. Encodes the branching
 * that the session_compact handler in index.ts performs, kept here (in the plain-.mjs module
 * the test suite imports) so the logic is unit-testable without a live pi session or a .ts
 * loader. The handler performs the pi.sendUserMessage side effect based on the return.
 *
 * @param {{ consolidateOnCompact: boolean, autoResumeAfterThreshold: boolean }} rules
 * @param {string} handoff  current handoff text ('' if none)
 * @returns {{ action: 'consolidate' | 'continue' | 'none' }}
 */
export function decideCompactionAction(rules, handoff) {
  if (rules.consolidateOnCompact) return { action: 'consolidate' };
  if (rules.autoResumeAfterThreshold) return { action: 'continue' };
  if (handoff && detectIncompleteTask(handoff)) return { action: 'continue' };
  return { action: 'none' };
}

// --- File I/O helpers ---

/**
 * Read MEMORY.md, truncating if over maxLines or MAX_BYTES.
 * Returns INITIAL_MEMORY in-memory if missing; only locked writes create the file.
 */
export function readMemoryIndex(maxLines) {
  try {
    const memoryDir = getMemoryDir();
    const memoryIndex = path.join(memoryDir, 'MEMORY.md');
    if (!fs.existsSync(memoryIndex)) {
      return INITIAL_MEMORY;
    }
    if (!isRegularFile(memoryIndex)) {
      logDiag('refusing to read unsafe MEMORY.md', 'not a regular file');
      return null;
    }
    const { text, truncated: oversized } = readTextPrefixSync(memoryIndex, MAX_BYTES);
    const lines = text.split('\n');
    if (oversized) {
      const truncated = lines.slice(0, maxLines).join('\n');
      return truncated + `\n\n<!-- memory truncated: MEMORY.md exceeds size limit; shorten the index -->`;
    }
    if (lines.length > maxLines) {
      const truncated = lines.slice(0, maxLines).join('\n');
      return truncated + `\n\n<!-- memory truncated: MEMORY.md exceeds ${maxLines}-line limit; shorten the index -->`;
    }
    return text;
  } catch (err) {
    logDiag('failed to read MEMORY.md', err);
    return null;
  }
}

// One-time, non-destructive cleanup: strip the retired last-session-recap entry from the
// index in BOTH the legacy and shared directories (so a later shared_dir toggle can't
// resurrect it), without touching the topic file on disk. Idempotent — only rewrites an
// index that actually still contains the line. Safe to call on every session start.
export async function retireRecapEntries() {
  for (const dir of [LEGACY_MEMORY_DIR, SHARED_MEMORY_DIR]) {
    const indexPath = path.join(dir, 'MEMORY.md');
    if (!fs.existsSync(indexPath)) continue;
    try {
      const result = await withLock(() => {
        const lines = readStoreFileSync(indexPath).split('\n');
        const kept = lines.filter(line => {
          const parsed = parseIndexLine(line);
          return !(parsed && parsed.filename === `${RESERVED_TOPIC_SLUG}.md` && !parsed.rest.split(' -- ')[0].includes('[pin]'));
        });
        if (kept.length !== lines.length) {
          if (dir === SHARED_MEMORY_DIR) addToRemovedList(dir, `${RESERVED_TOPIC_SLUG}.md`);
          atomicWriteFileSync(indexPath, kept.join('\n'));
        }
        return true;
      }, dir);
      if (result === null) logDiag('recap cleanup deferred', LOCK_BUSY_MESSAGE);
    } catch (err) {
      logDiag('failed to retire last-session-recap index entries', err);
    }
  }
}

// --- Index line helpers ---

/**
 * Parse a MEMORY.md index line.
 * Format: - [Topic Name](file.md) [pin] YYYY-MM-DD [stale?] -- summary
 * Returns null for non-entry lines (headings, blanks, etc.).
 */
export function parseIndexLine(line) {
  const match = line.match(/^(\s*-\s+\[)([^\]]+)(\]\()([^)]+)(\))(.*)/);
  if (!match) return null;
  const filename = match[4];
  // Reject path-traversal-capable filenames read back from MEMORY.md (the link target is
  // otherwise unrestricted). Not reachable via normal write_memory calls (toSlug() cannot
  // produce these characters) — this guards against a corrupted or maliciously co-written
  // index file (a real, if narrow, risk once shared_dir puts another tool in the trust
  // boundary) flowing into any path.join(memoryDir, filename) call downstream.
  if (!isSafeTopicFilename(filename)) return null;
  return {
    prefix:   match[1],
    name:     match[2],
    mid:      match[3] + match[4] + match[5],
    filename,
    rest:     match[6],
  };
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// Returns current local datetime as ISO 8601 with host timezone offset: 2026-08-06T23:15:30+08:00
function nowIso() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const offsetMins = -d.getTimezoneOffset(); // getTimezoneOffset() is inverted
  const sign = offsetMins >= 0 ? '+' : '-';
  const absM = Math.abs(offsetMins);
  const tz = `${sign}${pad(Math.floor(absM / 60))}:${pad(absM % 60)}`;
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${tz}`
  );
}

function daysSince(dateStr) {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return null;
  return Math.floor((Date.now() - d.getTime()) / 86400000);
}

export function toSlug(topic) {
  return topic
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

export const MAX_SUMMARY_LENGTH = 500;

// Retired topic slug: last-session-recap is no longer a valid write target. Its role (durable
// session orientation) is superseded by durable topic memories plus the extension-managed
// HANDOFF.md compaction summary. Rejecting by normalized slug catches every alias
// ('Last Session Recap', 'last session recap', etc.) that toSlug() maps to this name.
export const RESERVED_TOPIC_SLUG = 'last-session-recap';

// Cap on codepoints, not code units, so a trailing surrogate pair is never split — a lone
// surrogate would persist as U+FFFD in MEMORY.md while the frontmatter keeps the raw \uXXXX
// escape, disagreeing on the final character.
function capSummary(summary) {
  const s = String(summary).replace(/\s+/g, ' ').trim();
  if (s.length <= MAX_SUMMARY_LENGTH) return s;
  return Array.from(s).slice(0, MAX_SUMMARY_LENGTH).join('');
}

function normalizeMemoryMetadata(topic, summary) {
  if (typeof topic !== 'string' || !topic.trim()) return 'topic must not be blank';
  if (/[\r\n\[\]\(\)]/.test(topic)) return 'topic must not contain newlines or Markdown link characters';
  if (!toSlug(topic)) return 'topic must contain at least one ASCII letter or number';
  return {
    topic: topic.trim(),
    summary: capSummary(summary),
  };
}

/**
 * Upsert a line in the index by filename. Appends if not found.
 * Preserves existing pin status when updating.
 */
function isPinned(rest) {
  return rest.split(' -- ')[0].includes('[pin]');
}

export function upsertIndexLine(lines, filename, name, summary, pin) {
  const dateStr = nowIso();
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseIndexLine(lines[i]);
    if (!parsed || parsed.filename !== filename) continue;
    const effectivePin = isPinned(parsed.rest) || pin;
    const pinToken = effectivePin ? ' [pin]' : '';
    lines[i] = `- [${name}](${filename})${pinToken} ${dateStr} -- ${summary}`;
    return lines;
  }
  // New entry
  const pinToken = pin ? ' [pin]' : '';
  lines.push(`- [${name}](${filename})${pinToken} ${dateStr} -- ${summary}`);
  return lines;
}

/**
 * Maintain index integrity: remove orphaned entries (topic file deleted),
 * deduplicate by filename (keep newest date), stamp/heal [stale?].
 * Runs after every mutating tool call — never on read.
 */
export function maintainIndex(lines, config, memoryDir = getMemoryDir()) {
  const { staleAfterDays } = config;

  // Pass 1: build Map<filename, {line, rest, parsed, idx}> — most-recent date wins, orphans excluded.
  const ISO_DATE_RE = /(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?)/;
  const best = new Map();
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseIndexLine(lines[i]);
    if (!parsed) continue;
    const { filename } = parsed;
    if (!isRegularFile(path.join(memoryDir, filename))) continue; // orphan or unsafe file
    const thisDate = (parsed.rest.match(ISO_DATE_RE) ?? [])[1] ?? '';
    const existing = best.get(filename);
    if (!existing) {
      best.set(filename, { line: lines[i], rest: parsed.rest, parsed, idx: i });
    } else {
      const existDate = (existing.rest.match(ISO_DATE_RE) ?? [])[1] ?? '';
      if (thisDate > existDate) best.set(filename, { line: lines[i], rest: parsed.rest, parsed, idx: i });
    }
  }

  // Pass 2: rebuild in original order — emit best entry once, apply stale stamping.
  const emitted = new Set();
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseIndexLine(lines[i]);
    if (!parsed) { result.push(lines[i]); continue; }
    const { filename } = parsed;
    if (!best.has(filename)) continue;       // orphan
    if (emitted.has(filename)) continue;     // duplicate — skip
    if (best.get(filename).idx !== i) continue; // not the best occurrence
    emitted.add(filename);

    let rest = parsed.rest;
    const pinned = isPinned(rest);
    if (pinned) rest = rest.replace(' [stale?]', '');
    if (!pinned && staleAfterDays > 0) {
      const dateMatch = rest.match(ISO_DATE_RE);
      if (dateMatch) {
        const age = daysSince(dateMatch[1]);
        if (age !== null && age > staleAfterDays) {
          if (!rest.includes('[stale?]')) rest = rest.replace(dateMatch[1], `${dateMatch[1]} [stale?]`);
        } else {
          rest = rest.replace(' [stale?]', '');
        }
      }
    }
    result.push(parsed.prefix + parsed.name + parsed.mid + rest);
  }

  return result;
}

/**
 * Find the first index entry whose name or filename matches the search string
 * (case-insensitive, substring match).
 */
// Locate an index entry by search string. An exact (case-insensitive) match on name or
// filename always wins outright. Otherwise, substring matches are collected: exactly one
// -> return it; more than one -> return an ambiguity signal so callers can refuse to mutate
// the wrong entry; none -> null.
// Returns { idx, parsed } | { ambiguous: true, names: string[] } | null.
function findIndexEntry(lines, search) {
  const s = search.trim().toLowerCase();
  const substringMatches = [];
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseIndexLine(lines[i]);
    if (!parsed) continue;
    const name = parsed.name.toLowerCase();
    const file = parsed.filename.toLowerCase();
    if (name === s || file === s) return { idx: i, parsed }; // exact match wins outright
    if (name.includes(s) || file.includes(s)) substringMatches.push({ idx: i, parsed });
  }
  if (substringMatches.length === 1) return substringMatches[0];
  if (substringMatches.length > 1) {
    return { ambiguous: true, names: substringMatches.map(m => m.parsed.name) };
  }
  return null;
}

/**
 * Search the index and topic file bodies for a case-insensitive substring.
 * Returns matches as { name, filename, matchType: 'index'|'body', snippet }.
 * Index matches take priority; a topic that matched the index is not also
 * returned as a body match.
 */
export function searchMemory(query) {
  const q = query.toLowerCase();
  const results = [];
  const indexedNames = new Set();
  const entries = readIndexEntries();
  const indexedFiles = new Set(entries.map(entry => entry.filename));

  // (a) index — name, filename, summary
  for (const entry of entries) {
    if (
      entry.name.toLowerCase().includes(q) ||
      entry.filename.toLowerCase().includes(q) ||
      entry.summary.toLowerCase().includes(q)
    ) {
      const snippet = entry.summary || entry.name;
      results.push({ name: entry.name, filename: entry.filename, matchType: 'index', snippet });
      indexedNames.add(entry.filename);
    }
  }

  // (b) topic file bodies — skip files already matched via index
  const SKIP = new Set(['MEMORY.md']);
  const memoryDir = getMemoryDir();
  if (!fs.existsSync(memoryDir)) return results;
  for (const file of fs.readdirSync(memoryDir)) {
    if (!isSafeTopicFilename(file) || !indexedFiles.has(file)) continue;
    if (SKIP.has(file) || indexedNames.has(file)) continue;
    const filePath = path.join(memoryDir, file);
    if (!isRegularFile(filePath)) continue;
    const { text } = readTextPrefixSync(filePath, MAX_BYTES);
    const lines = text.split('\n');
    for (const line of lines) {
      if (line.toLowerCase().includes(q)) {
        const snippet = line.trim().slice(0, 120);
        results.push({ name: file.replace(/\.md$/, ''), filename: file, matchType: 'body', snippet });
        break; // first matching line per file
      }
    }
  }

  return results;
}

// --- Concurrency ---

/**
 * Cross-process advisory lock shared with openclaude-memory. The first tab-separated
 * field is the PID it uses for liveness checks; the full token prevents a former owner
 * from deleting a lock it no longer owns.
 */
function lockHolderAlive(lockPath, age) {
  let pid;
  try { pid = Number.parseInt(fs.readFileSync(lockPath, 'utf8').trim().split('\t')[0], 10); }
  catch { pid = NaN; }
  if (!Number.isInteger(pid) || pid <= 0) return age <= LOCK_STALE_HARD_MS;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code !== 'ESRCH'; }
}

function tryAcquireLock(lockPath) {
  const token = `${process.pid}\t${Date.now()}\t${Math.random().toString(36).slice(2)}`;
  try {
    fs.writeFileSync(lockPath, token, { flag: 'wx' });
    return token;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  try {
    const stat = fs.lstatSync(lockPath);
    if (!stat.isFile()) return null;
    const age = Date.now() - stat.mtimeMs;
    if (age > LOCK_STALE_MS && !lockHolderAlive(lockPath, age)) {
      const fresh = fs.lstatSync(lockPath);
      if (fresh.ino !== stat.ino || fresh.mtimeMs !== stat.mtimeMs) return null;
      try { fs.unlinkSync(lockPath); } catch {}
      try {
        fs.writeFileSync(lockPath, token, { flag: 'wx' });
        return token;
      } catch (err) {
        if (err.code !== 'EEXIST') throw err;
      }
    }
  } catch { /* lock changed while inspected; caller retries */ }
  return null;
}

function releaseLock(lockPath, token) {
  try {
    if (fs.readFileSync(lockPath, 'utf8') === token) fs.unlinkSync(lockPath);
  } catch { /* lock was already released or replaced */ }
}

async function withLock(fn, memoryDir = getMemoryDir()) {
  const sharedDir = memoryDir === SHARED_MEMORY_DIR;
  fs.mkdirSync(memoryDir, { recursive: true });
  const lockPath = path.join(memoryDir, '.lock');
  const deadline = Date.now() + (sharedDir ? LOCK_SHARED_TIMEOUT_MS : 500);
  let token;
  do {
    token = tryAcquireLock(lockPath);
    if (token) {
      try { return await fn(memoryDir); }
      finally { releaseLock(lockPath, token); }
    }
    await new Promise(r => setTimeout(r, 20));
  } while (Date.now() < deadline);

  if (!sharedDir) return null;
  await new Promise(r => setTimeout(r, LOCK_RETRY_DELAY_MS));
  const retryToken = tryAcquireLock(lockPath);
  if (!retryToken) return null;
  try { return await fn(memoryDir); }
  finally { releaseLock(lockPath, retryToken); }
}

// --- Tool execute functions ---
// Called by both pi tools (index.ts) and /memory command handler directly.

export async function executeWriteMemory({ topic, content, summary, pin = false, mode = 'append', overwrite = undefined }) {
  const metadata = normalizeMemoryMetadata(topic, summary);
  if (typeof metadata === 'string') return `Invalid topic: ${metadata}.`;
  ({ topic, summary } = metadata);

  if (toSlug(topic) === RESERVED_TOPIC_SLUG) {
    return `Reserved topic: "${RESERVED_TOPIC_SLUG}" has been retired. Persist durable facts as their own topics; automatic session orientation is managed in HANDOFF.md.`;
  }
  if (toSlug(topic) === 'memory') return 'Invalid topic: "MEMORY.md" is reserved for the memory index.';

  // backwards compat: overwrite: true maps to mode: 'replace'
  const replace = mode === 'replace' || overwrite === true;
  const result = await withLock(memoryDir => {
    const memoryIndex = path.join(memoryDir, 'MEMORY.md');
    fs.mkdirSync(memoryDir, { recursive: true });

    // Read index once — reused for topic-name lookup and upsert
    const rawIndex = fs.existsSync(memoryIndex)
      ? readStoreFileSync(memoryIndex)
      : INITIAL_MEMORY;

    // Preserve the indexed filename for an exact existing topic name. A different
    // indexed topic with the same slug gets a numeric suffix instead of sharing a file.
    let filename = toSlug(topic) + '.md';
    const indexed = new Set();
    let matchedExisting = false;
    for (const line of rawIndex.split('\n')) {
      const parsed = parseIndexLine(line);
      if (!parsed) continue;
      indexed.add(parsed.filename);
      if (parsed.name.toLowerCase() === topic.toLowerCase()) {
        filename = parsed.filename;
        matchedExisting = true;
      }
    }
    if (!matchedExisting) {
      const base = filename.slice(0, -3);
      let n = 2;
      while (indexed.has(filename) || fs.existsSync(path.join(memoryDir, filename))) {
        const candidate = path.join(memoryDir, filename);
        if (!indexed.has(filename) && isRegularFile(candidate)) {
          const block = readTextPrefixSync(candidate, MAX_BYTES).text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
          let name = block?.[1].match(/^name:\s*(.+)$/m)?.[1].trim() || '';
          if (name.startsWith('"')) { try { name = JSON.parse(name); } catch {} }
          else name = name.replace(/^'|'$/g, '');
          if (typeof name === 'string' && name.toLowerCase() === topic.toLowerCase()) break;
        }
        filename = `${base}-${n++}.md`;
      }
    }
    const topicPath = path.join(memoryDir, filename);
    if (fs.existsSync(topicPath) && !isRegularFile(topicPath))
      return `Invalid topic: "${filename}" is not a regular file.`;

    const previous = fs.existsSync(topicPath) ? readStoreFileSync(topicPath) : null;
    const isNew = previous === null;
    const dt = nowIso();
    const match = previous?.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    let fm = match ? match[1].replace(/\r\n/g, '\n') : 'metadata:\n  node_type: memory';
    const fields = { name: JSON.stringify(topic), description: JSON.stringify(summary), last_updated: dt };
    if (!/^created:/m.test(fm)) fields.created = dt;
    for (const [key, value] of Object.entries(fields)) {
      const re = new RegExp(`^${key}:.*$`, 'm');
      fm = re.test(fm) ? fm.replace(re, () => `${key}: ${value}`) : fm + `\n${key}: ${value}`;
    }
    const oldBody = match ? previous.slice(match[0].length) : previous || '';
    const body = isNew || replace ? '\n' + content + '\n' : oldBody + `\n## ${today()}\n\n${content}\n`;
    const wasRemoved = memoryDir === SHARED_MEMORY_DIR && readRemovedList(memoryDir).has(filename);
    let indexWritten = false;
    try {
      atomicWriteFileSync(topicPath, `---\n${fm}\n---\n${body}`);
      let lines = upsertIndexLine(rawIndex.split('\n'), filename, topic, summary, pin);
      lines = maintainIndex(lines, parseRules(), memoryDir);
      atomicWriteFileSync(memoryIndex, lines.join('\n'));
      indexWritten = true;
      if (memoryDir === SHARED_MEMORY_DIR) removeFromRemovedList(memoryDir, filename);
    } catch (error) {
      try {
        if (indexWritten) atomicWriteFileSync(memoryIndex, rawIndex);
        if (previous !== null) atomicWriteFileSync(topicPath, previous);
        else if (fs.existsSync(topicPath)) fs.unlinkSync(topicPath);
        if (wasRemoved) addToRemovedList(memoryDir, filename);
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], `Memory update and rollback failed; inspect ${topicPath} and ${memoryIndex}.`);
      }
      throw error;
    }

    return `${isNew ? 'Created' : 'Updated'} memory topic "${topic}" (${filename}).`;
  });
  return result ?? LOCK_BUSY_MESSAGE;
}

export async function executeRemoveMemory({ topic }) {
  if (typeof topic !== 'string' || !topic.trim()) return 'Invalid topic: topic must not be blank.';
  const result = await withLock(memoryDir => {
    const memoryIndex = path.join(memoryDir, 'MEMORY.md');
    if (!fs.existsSync(memoryIndex)) return 'No memory index found.';

    let lines = readStoreFileSync(memoryIndex).split('\n');
    const found = findIndexEntry(lines, topic);

    if (!found) return `No entry found matching "${topic}".`;
    if (found.ambiguous)
      return `Multiple entries match "${topic}", be more specific: ${found.names.join(', ')}`;

    if (isPinned(found.parsed.rest))
      return `Cannot remove "${found.parsed.name}" — it is pinned. Unpin it first with: /memory unpin ${topic}`;

    lines.splice(found.idx, 1);
    lines = maintainIndex(lines, parseRules(), memoryDir);
    if (memoryDir === SHARED_MEMORY_DIR) addToRemovedList(memoryDir, found.parsed.filename);
    atomicWriteFileSync(memoryIndex, lines.join('\n'));
    return `Removed "${found.parsed.name}" from the index. Topic file is preserved on disk.`;
  });
  return result ?? LOCK_BUSY_MESSAGE;
}

export async function executePinMemory({ topic, pin }) {
  if (typeof topic !== 'string' || !topic.trim()) return 'Invalid topic: topic must not be blank.';
  const result = await withLock(memoryDir => {
    const memoryIndex = path.join(memoryDir, 'MEMORY.md');
    if (!fs.existsSync(memoryIndex)) return 'No memory index found.';

    let lines = readStoreFileSync(memoryIndex).split('\n');
    const found = findIndexEntry(lines, topic);

    if (!found) return `No entry found matching "${topic}".`;
    if (found.ambiguous)
      return `Multiple entries match "${topic}", be more specific: ${found.names.join(', ')}`;

    const { idx, parsed } = found;
    const before = lines[idx];
    const isCurrentlyPinned = isPinned(parsed.rest);

    if (pin === isCurrentlyPinned)
      return `"${parsed.name}" is already ${pin ? 'pinned' : 'unpinned'}.`;

    if (pin) {
      // Insert [pin] immediately after the closing ) of the markdown link
      lines[idx] = lines[idx].replace(/(\]\([^)]+\))/, '$1 [pin]');
    } else {
      const delimiter = lines[idx].indexOf(' -- ');
      const end = delimiter < 0 ? lines[idx].length : delimiter;
      lines[idx] = lines[idx].slice(0, end).replace(' [pin]', '') + lines[idx].slice(end);
    }

    lines = maintainIndex(lines, parseRules(), memoryDir);
    const afterLine = lines.find(l => parseIndexLine(l)?.filename === parsed.filename) ?? lines[idx];
    atomicWriteFileSync(memoryIndex, lines.join('\n'));
    return `${pin ? 'Pinned' : 'Unpinned'} "${parsed.name}".\nBefore: ${before}\n After: ${afterLine}`;
  });
  return result ?? LOCK_BUSY_MESSAGE;
}

// --- Compaction handoff ---

// Includes header, truncation marker, and final newline. History reads are limited to MAX_BYTES.
export const MAX_HANDOFF_SUMMARY_BYTES = 12 * 1024;
const HANDOFF_TRUNCATION = '<!-- handoff truncated: entry exceeds size limit -->';

function capHandoffEntry(text, marker = HANDOFF_TRUNCATION) {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= MAX_HANDOFF_SUMMARY_BYTES) return text;
  const suffix = `\n\n${marker}\n`;
  let end = MAX_HANDOFF_SUMMARY_BYTES - Buffer.byteLength(suffix);
  while ((buffer[end] & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end).toString('utf8') + suffix;
}

// full=false (injection read) is bounded to the MAX_BYTES tail; full=true (rewrite paths)
// reads the whole file, because a rewrite that only sees the tail would silently drop the
// oldest retained sections once handoff_keep × MAX_HANDOFF_SUMMARY_BYTES passes MAX_BYTES.
// The file stays design-bounded (handoff_keep capped entries, re-capped on every write),
// so the full read cannot grow unbounded.
function readHandoffSections(full = false) {
  migrateLegacyHandoff();
  if (!fs.existsSync(HANDOFF_FILE)) return [];
  let text, truncated;
  if (full) {
    text = readStoreFileSync(HANDOFF_FILE);
    truncated = false;
  } else {
    ({ text, truncated } = readTextPrefixSync(HANDOFF_FILE, MAX_BYTES, true));
  }
  if (truncated) {
    // The tail may start inside an older entry. Keep complete newer entries when available.
    const header = /^## /m.exec(text);
    text = header ? text.slice(header.index) : `${HANDOFF_TRUNCATION}\n\n${text}`;
  }
  return text.split(/(?=^## )/m).filter(s => s.trim()).map(s => capHandoffEntry(s));
}

/**
 * Extract the last N assistant text messages from a messagesToSummarize array,
 * format as terse bullet points, and append a dated entry to HANDOFF.md.
 * Prunes the file to retain only the last `handoffKeep` entries.
 * Returns a status so the caller can tell an empty/disabled handoff apart from a real write:
 *   'disabled' — handoffKeep === 0
 *   'empty'    — nothing survived filtering (no assistant text, or only fences/headers)
 *   'written'  — a handoff entry was written to disk
 * @returns {'written' | 'empty' | 'disabled'}
 */
export function writeHandoff(messages, reason, handoffKeep = DEFAULT_HANDOFF_KEEP) {
  if (handoffKeep === 0) return 'disabled';

  // Collect assistant text blocks (skip thinking, tool calls, non-assistant roles)
  const textBlocks = [];
  for (const msg of messages) {
    if (msg.role !== 'assistant') continue;
    const text = msg.content
      .filter(c => c.type === 'text')
      .map(c => c.text)
      .join('')
      .trim();
    if (text) textBlocks.push(text);
  }

  if (textBlocks.length === 0) return 'empty';

  // Take the last 3 assistant messages (closest to the compaction cut point)
  const tail = textBlocks.slice(-3);

  // Convert each block to bullet lines: drop blanks, fences, pure headers
  const MAX_BULLETS = 15;
  const bullets = [];
  for (const block of tail) {
    for (const raw of block.split('\n')) {
      if (bullets.length >= MAX_BULLETS) break;
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('```')) continue;
      if (/^#{1,6}\s/.test(line)) continue;  // markdown headers
      bullets.push('- ' + line.replace(/^[-*]\s+/, '').replace(/\*{1,2}([^*]+)\*{1,2}/g, '$1'));
    }
  }

  if (bullets.length === 0) return 'empty';

  const entry = capHandoffEntry(`## ${nowIso()} (${reason})\n\n${bullets.join('\n')}\n`);
  const sections = readHandoffSections(true);
  sections.push(entry);
  const pruned = sections.slice(-handoffKeep).map(s => capHandoffEntry(s.trimEnd() + '\n')).join('');
  atomicWriteFileSync(HANDOFF_FILE, pruned.trimStart());
  return 'written';
}

/**
 * Automatic threshold-consolidation handoff: replace the latest HANDOFF entry (the raw
 * last-assistant-message scrape written by writeHandoff in session_before_compact) with pi's
 * post-compaction summary, which is a more coherent orientation than the raw scrape. Embedded
 * `## ` headings in the summary are demoted to `### ` so the summary stays a single retained
 * section (readHandoff/pruning split on top-level `## `). Oversized summaries are capped.
 * Respects the handoff_keep disable contract. Returns 'written' | 'disabled'.
 * @returns {'written' | 'disabled'}
 */
export function replaceLatestHandoffWithCompactionSummary(summary, reason, handoffKeep = DEFAULT_HANDOFF_KEEP) {
  if (handoffKeep === 0) return 'disabled';

  const body = String(summary).replace(/^## /gm, '### ').trim();
  const entry = capHandoffEntry(
    `## ${nowIso()} Consolidation (${reason})\n\n${body}\n`,
    '<!-- summary truncated: compaction summary exceeds size limit -->',
  );
  const sections = readHandoffSections(true);
  // Replace the latest section (the raw pre-compaction handoff) rather than append a second one.
  if (sections.length > 0) sections[sections.length - 1] = entry;
  else sections.push(entry);
  const pruned = sections.slice(-handoffKeep).map(s => capHandoffEntry(s.trimEnd() + '\n')).join('');
  atomicWriteFileSync(HANDOFF_FILE, pruned.trimStart());
  return 'written';
}

// One-time migration: if HANDOFF_FILE doesn't exist yet but the pre-relocation legacy path
// does, copy content forward. Old file stays on disk (never deleted), becomes inert. Shared
// by both writeHandoff and readHandoff so a user reading handoff content before the first
// post-upgrade compaction fires still sees pre-existing legacy content, not an empty block.
function migrateLegacyHandoff() {
  const oldHandoffPath = path.join(LEGACY_MEMORY_DIR, 'HANDOFF.md');
  if (!fs.existsSync(HANDOFF_FILE) && fs.existsSync(oldHandoffPath)) {
    fs.copyFileSync(oldHandoffPath, HANDOFF_FILE);
  }
}

/**
 * Read the most recent entry from HANDOFF.md for system prompt injection.
 * Returns empty string if the file doesn't exist or is empty.
 */
export function readHandoff() {
  const sections = readHandoffSections();
  return sections.length > 0 ? sections[sections.length - 1].trim() : '';
}

// --- Display ---

/**
 * Parse MEMORY.md index into structured entries for UI and display use.
 */
export function readIndexEntries() {
  const memoryIndex = getMemoryIndex();
  if (!isRegularFile(memoryIndex)) return [];
  const { text: raw } = readTextPrefixSync(memoryIndex, MAX_BYTES);
  const entries = [];
  for (const line of raw.split('\n')) {
    const parsed = parseIndexLine(line);
    if (!parsed) continue;
    const dateMatch    = parsed.rest.match(/(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?)/);
    const summaryMatch = parsed.rest.match(/--\s+(.+)$/);
    entries.push({
      name:     parsed.name,
      filename: parsed.filename,
      date:     dateMatch    ? dateMatch[1]    : '—',
      summary:  summaryMatch ? summaryMatch[1] : '',
      pinned:   isPinned(parsed.rest),
      stale:    parsed.rest.includes('[stale?]'),
    });
  }
  return entries;
}

/**
 * Read a topic file's body (frontmatter stripped) for display.
 */
export function readTopicContent(filename) {
  if (!isSafeTopicFilename(filename)) return '_(file not found)_';
  const filePath = path.join(getMemoryDir(), filename);
  if (!isRegularFile(filePath)) return '_(file not found)_';
  const { text, truncated } = readTextPrefixSync(filePath, MAX_BYTES);
  const fmMatch = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  const body = fmMatch ? text.slice(fmMatch[0].length).trimStart() : text;
  return truncated
    ? body + '\n\n<!-- memory truncated: topic exceeds size limit; read the file directly for the full body -->'
    : body;
}
