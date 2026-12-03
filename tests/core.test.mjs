/**
 * Core logic smoke tests for openpi-memory
 *
 * Run: node tests/core.test.mjs
 *
 * STATE ISOLATION:
 * PI_CODING_AGENT_DIR is fixed at memory-core load time; getMemoryDir()/getMemoryIndex()
 * resolve fresh on every call based on parseRules().sharedDir (default false, so they
 * resolve under PI_CODING_AGENT_DIR/memory/ unless a test explicitly sets shared_dir: true).
 * We set PI_CODING_AGENT_DIR to a temp dir before the dynamic import so
 * the module initialises against the temp dir for the entire run.
 *
 * Tests are sequential; each section notes any state dependencies.
 */

import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

// ── Temp dir setup (must happen before importing memory-core) ──────────────

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-memory-test-'));
process.env.PI_CODING_AGENT_DIR = TMP;

const SHARED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-memory-shared-home-'));
process.env.PI_SHARED_MEMORY_HOME = SHARED_HOME;

process.on('exit', () => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.rmSync(SHARED_HOME, { recursive: true, force: true });
});

// ── Import core (after PI_CODING_AGENT_DIR is set) ────────────────────────

const {
  getMemoryDir,
  getMemoryIndex,
  MEMORY_RULES,
  HANDOFF_FILE,
  MAX_BYTES,
  DEFAULT_AUTO_RESUME_AFTER_THRESHOLD,
  DEFAULT_CONSOLIDATE_ON_COMPACT,
  buildCompactionConsolidationPrompt,
  buildConsolidationPrompt,
  parseRules,
  renderRulesToMarkdown,
  toSlug,
  parseIndexLine,
  upsertIndexLine,
  maintainIndex,
  executeWriteMemory,
  executeRemoveMemory,
  executePinMemory,
  readMemoryIndex,
  readIndexEntries,
  readTopicContent,
  writeHandoff,
  replaceLatestHandoffWithCompactionSummary,
  readHandoff,
  searchMemory,
  detectIncompleteTask,
  decideCompactionAction,
  _resetCarryOver,
  retireRecapEntries,
} = await import('../extensions/memory-core.mjs');

// ── Test runner ───────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.message}`);
    failed++;
  }
}

// Helper: write memory.jsonc with custom content
function writeRules(content) {
  fs.mkdirSync(path.dirname(MEMORY_RULES), { recursive: true });
  fs.writeFileSync(MEMORY_RULES, content, 'utf8');
}

// Helper: read MEMORY.md
function readIndex() {
  return fs.existsSync(getMemoryIndex()) ? fs.readFileSync(getMemoryIndex(), 'utf8') : null;
}

// ═══════════════════════════════════════════════════════════
// 1. parseRules — clamping and JSONC parsing
// ═══════════════════════════════════════════════════════════

console.log('\n--- 1. parseRules ---');

await test('defaults: missing file returns defaults', async () => {
  // Remove any existing RULES.jsonc so defaults are exercised
  if (fs.existsSync(MEMORY_RULES)) fs.unlinkSync(MEMORY_RULES);
  const r = parseRules();
  assert.equal(r.maxLines, 300, 'default maxLines');
  assert.equal(r.staleAfterDays, 180, 'default staleAfterDays');
  assert.equal(r.injectEveryNTurns, 5, 'default injectEveryNTurns');
});

await test('max_lines clamps to 50 minimum', async () => {
  writeRules('{ "max_lines": 10 }');
  const r = parseRules();
  assert.equal(r.maxLines, 50, 'should clamp to 50');
});

await test('max_lines clamps to 1000 maximum', async () => {
  writeRules('{ "max_lines": 9999 }');
  const r = parseRules();
  assert.equal(r.maxLines, 1000, 'should clamp to 1000');
});

await test('stale_after_days=0 disables stale flagging', async () => {
  writeRules('{ "stale_after_days": 0 }');
  const r = parseRules();
  assert.equal(r.staleAfterDays, 0, 'should allow 0');
});

await test('inject_every_n_turns clamps to 1 minimum', async () => {
  writeRules('{ "inject_every_n_turns": 0 }');
  const r = parseRules();
  assert.equal(r.injectEveryNTurns, 1, 'should clamp to 1');
});

await test('parseRules: non-object root falls back to defaults (with the usual parse-failure trace)', async () => {
  const diag = [];
  const origErr = console.error;
  console.error = (...args) => diag.push(args.join(' '));
  try {
    for (const root of ['[1,2,3]', '"str"', '42']) {
      writeRules(root);
      const r = parseRules();
      assert.equal(r.maxLines, 300, `${root}: maxLines falls back to default`);
      assert.equal(r.handoffKeep, 3, `${root}: handoffKeep falls back to default`);
    }
  } finally {
    console.error = origErr;
  }
  assert.ok(diag.some(l => l.includes('memory.jsonc parse failed')),
    'non-object root logs the parse-failure diagnostic (silent default would hide the misconfiguration)');
  writeRules('{ "max_lines": 900 }');
});

await test('handoff_keep defaults to 3', async () => {
  if (fs.existsSync(MEMORY_RULES)) fs.unlinkSync(MEMORY_RULES);
  const r = parseRules();
  assert.equal(r.handoffKeep, 3, 'default handoffKeep');
});

await test('handoff_keep=0 disables handoff', async () => {
  writeRules('{ "handoff_keep": 0 }');
  const r = parseRules();
  assert.equal(r.handoffKeep, 0, 'should allow 0');
});

await test('JSONC: // line comments are stripped', async () => {
  writeRules(`{
    // this is a comment
    "max_lines": 100,
    "inject_every_n_turns": 3
  }`);
  const r = parseRules();
  assert.equal(r.maxLines, 100, 'max_lines parsed through comment strip');
  assert.equal(r.injectEveryNTurns, 3, 'inject_every_n_turns parsed');
});

await test('JSONC: trailing commas are tolerated', async () => {
  writeRules(`{
    "max_lines": 75,
    "stale_after_days": 90,
  }`);
  const r = parseRules();
  assert.equal(r.maxLines, 75, 'max_lines parsed with trailing comma');
  assert.equal(r.staleAfterDays, 90, 'stale_after_days parsed');
});

await test('rules arrays are parsed', async () => {
  writeRules(`{
    "always_persist": ["Fact A", "Fact B"],
    "never_persist": ["Skip this"],
    "always_ask": ["Credentials"]
  }`);
  const r = parseRules();
  assert.deepEqual(r.alwaysPersist, ['Fact A', 'Fact B']);
  assert.deepEqual(r.neverPersist, ['Skip this']);
  assert.deepEqual(r.alwaysAsk, ['Credentials']);
});

// ═══════════════════════════════════════════════════════════
// 2. renderRulesToMarkdown — output shape
// ═══════════════════════════════════════════════════════════

console.log('\n--- 2. renderRulesToMarkdown ---');

await test('sections are present in output', async () => {
  const rules = {
    alwaysPersist: ['Item A'],
    neverPersist: ['Item B'],
    alwaysAsk: ['Credentials'],
    maxLines: 200,
    staleAfterDays: 180,
    injectEveryNTurns: 5,
  };
  const md = renderRulesToMarkdown(rules);
  assert.ok(md.includes('## Always persist'), 'always persist section');
  assert.ok(md.includes('## Never persist'), 'never persist section');
  assert.ok(md.includes('## Always ask before persisting'), 'always ask section');
  assert.ok(md.includes('- Item A'), 'item rendered');
});

await test('config scalars are not in rendered output', async () => {
  const rules = {
    alwaysPersist: ['X'],
    neverPersist: [],
    alwaysAsk: [],
    maxLines: 123,
    staleAfterDays: 45,
    injectEveryNTurns: 7,
  };
  const md = renderRulesToMarkdown(rules);
  assert.ok(!md.includes('max_lines'), 'max_lines not in output');
  assert.ok(!md.includes('stale_after_days'), 'stale_after_days not in output');
  assert.ok(!md.includes('inject_every_n_turns'), 'inject_every_n_turns not in output');
  assert.ok(!md.includes('123'), 'scalar value not in output');
});

await test('empty arrays produce no section', async () => {
  const rules = { alwaysPersist: ['X'], neverPersist: [], alwaysAsk: [], maxLines: 200, staleAfterDays: 180, injectEveryNTurns: 5 };
  const md = renderRulesToMarkdown(rules);
  assert.ok(!md.includes('## Never persist'), 'empty section omitted');
  assert.ok(!md.includes('## Always ask'), 'empty section omitted');
});

// ═══════════════════════════════════════════════════════════
// 3. toSlug / parseIndexLine
// ═══════════════════════════════════════════════════════════

console.log('\n--- 3. toSlug / parseIndexLine ---');

await test('toSlug: spaces become hyphens, lowercase', async () => {
  assert.equal(toSlug('PostgreSQL Setup'), 'postgresql-setup');
});

await test('toSlug: special chars removed, consecutive hyphens collapsed', async () => {
  assert.equal(toSlug('Node.js & npm!'), 'nodejs-npm');
});

await test('parseIndexLine: parses standard entry', async () => {
  const parsed = parseIndexLine('- [PostgreSQL Setup](postgresql-setup.md) 2026-01-01 -- Database config');
  assert.ok(parsed, 'should parse');
  assert.equal(parsed.name, 'PostgreSQL Setup');
  assert.equal(parsed.filename, 'postgresql-setup.md');
});

await test('parseIndexLine: detects [pin] in rest', async () => {
  const parsed = parseIndexLine('- [Topic](topic.md) [pin] 2026-01-01 -- summary');
  assert.ok(parsed, 'should parse');
  assert.ok(parsed.rest.includes('[pin]'), 'pin detected in rest');
});

await test('parseIndexLine: returns null for non-entry lines', async () => {
  assert.equal(parseIndexLine('# Memory Index'), null);
  assert.equal(parseIndexLine(''), null);
  assert.equal(parseIndexLine('Some random text'), null);
});

// ═══════════════════════════════════════════════════════════
// 4. upsertIndexLine / maintainIndex
// ═══════════════════════════════════════════════════════════

console.log('\n--- 4. upsertIndexLine / maintainIndex ---');

await test('upsertIndexLine: adds new entry with full datetime', async () => {
  const lines = ['# Memory Index', ''];
  const result = upsertIndexLine(lines, 'test.md', 'Test', 'A test entry', false);
  const entry = result.find(l => l.includes('test.md'));
  assert.ok(entry, 'entry should be added');
  assert.ok(entry.includes('Test'), 'name in entry');
  assert.ok(entry.includes('A test entry'), 'summary in entry');
  assert.ok(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/.test(entry), 'entry has full datetime with tz offset');
});

await test('upsertIndexLine: updates existing entry by filename', async () => {
  const lines = [
    '# Memory Index',
    '- [Old Topic](test.md) 2025-01-01 -- old summary',
  ];
  const result = upsertIndexLine(lines, 'test.md', 'New Topic', 'new summary', false);
  const entries = result.filter(l => l.includes('test.md'));
  assert.equal(entries.length, 1, 'no duplicate');
  assert.ok(entries[0].includes('new summary'), 'summary updated');
});

await test('upsertIndexLine: preserves existing pin on update', async () => {
  const lines = ['- [Topic](t.md) [pin] 2025-01-01 -- summary'];
  const result = upsertIndexLine(lines, 't.md', 'Topic', 'new summary', false);
  assert.ok(result[0].includes('[pin]'), 'pin preserved on update');
});

await test('maintainIndex: removes orphaned entries', async () => {
  // Create a fake topic file, add to index, then delete the file
  fs.mkdirSync(getMemoryDir(), { recursive: true });
  const orphanPath = path.join(getMemoryDir(), 'orphan.md');
  fs.writeFileSync(orphanPath, '---\nname: Orphan\n---\n', 'utf8');

  let lines = ['# Memory Index', '- [Orphan](orphan.md) 2026-01-01 -- orphan entry'];
  fs.unlinkSync(orphanPath); // delete the file

  const config = { staleAfterDays: 180 };
  const result = maintainIndex(lines, config);
  assert.ok(!result.some(l => l.includes('orphan.md')), 'orphan removed');
});

await test('maintainIndex: deduplicates by filename (keeps newer date)', async () => {
  fs.mkdirSync(getMemoryDir(), { recursive: true });
  const dupPath = path.join(getMemoryDir(), 'dup.md');
  fs.writeFileSync(dupPath, '---\nname: Dup\n---\n', 'utf8');

  const lines = [
    '# Memory Index',
    '- [Dup v1](dup.md) 2025-01-01 -- older',
    '- [Dup v2](dup.md) 2026-01-01 -- newer',
  ];
  const result = maintainIndex(lines, { staleAfterDays: 180 });
  const entries = result.filter(l => l.includes('dup.md'));
  assert.equal(entries.length, 1, 'one entry after dedup');
  assert.ok(entries[0].includes('2026-01-01'), 'newer date kept');

  fs.unlinkSync(dupPath);
});

await test('maintainIndex: stamps [stale?] on old entries', async () => {
  fs.mkdirSync(getMemoryDir(), { recursive: true });
  const stalePath = path.join(getMemoryDir(), 'stale-topic.md');
  fs.writeFileSync(stalePath, '---\nname: Stale\n---\n', 'utf8');

  const lines = ['- [Stale](stale-topic.md) 2020-01-01 -- very old'];
  const result = maintainIndex(lines, { staleAfterDays: 180 });
  assert.ok(result.some(l => l.includes('[stale?]')), 'stale flag added');

  fs.unlinkSync(stalePath);
});

await test('maintainIndex: stale_after_days=0 disables stale flagging', async () => {
  fs.mkdirSync(getMemoryDir(), { recursive: true });
  const nostale = path.join(getMemoryDir(), 'nostale.md');
  fs.writeFileSync(nostale, '---\nname: NoStale\n---\n', 'utf8');

  const lines = ['- [NoStale](nostale.md) 2020-01-01 -- old but no stale flag'];
  const result = maintainIndex(lines, { staleAfterDays: 0 });
  assert.ok(!result.some(l => l.includes('[stale?]')), 'no stale flag when disabled');

  fs.unlinkSync(nostale);
});

// ═══════════════════════════════════════════════════════════
// 5. write_memory tool execute
// ═══════════════════════════════════════════════════════════

console.log('\n--- 5. write_memory ---');

// Reset index for clean tool tests
fs.mkdirSync(getMemoryDir(), { recursive: true });
fs.writeFileSync(getMemoryIndex(), '# Memory Index\n\n', 'utf8');
writeRules('{ "max_lines": 200, "stale_after_days": 180, "inject_every_n_turns": 5 }');

await test('write_memory: creates topic file and index entry', async () => {
  const result = await executeWriteMemory({
    topic: 'PostgreSQL Setup',
    content: 'Connection string: postgres://localhost:5432/mydb',
    summary: 'Postgres connection config',
    pin: false,
  });
  assert.ok(result.includes('Created'), 'result says Created');
  assert.ok(result.includes('postgresql-setup.md'), 'filename in result');

  const idx = readIndex();
  assert.ok(idx.includes('PostgreSQL Setup'), 'entry in index');
  assert.ok(idx.includes('postgresql-setup.md'), 'filename in index');
  assert.ok(idx.includes('Postgres connection config'), 'summary in index');

  // frontmatter: both created and last_updated with time
  const topicContent = fs.readFileSync(path.join(getMemoryDir(), 'postgresql-setup.md'), 'utf8');
  assert.ok(topicContent.includes('created:'), 'created field present');
  assert.ok(topicContent.includes('last_updated:'), 'last_updated field present');
  assert.ok(/created: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/.test(topicContent), 'created has datetime with tz offset');
  assert.ok(/last_updated: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/.test(topicContent), 'last_updated has datetime with tz offset');
});

await test('write_memory: second write appends with date heading and updates last_updated', async () => {
  await executeWriteMemory({
    topic: 'PostgreSQL Setup',
    content: 'Added replica connection string.',
    summary: 'Postgres connection config',
    pin: false,
  });
  const result = await executeWriteMemory({
    topic: 'PostgreSQL Setup',
    content: 'Added replica connection string.',
    summary: 'Postgres connection config',
    pin: false,
  });
  assert.ok(result.includes('Updated'), 'result says Updated');

  const topicPath = path.join(getMemoryDir(), 'postgresql-setup.md');
  const content = fs.readFileSync(topicPath, 'utf8');
  assert.ok(content.includes('## '), 'date heading appended');
  assert.ok(/last_updated: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/.test(content), 'last_updated refreshed');
  // only one created: field (not duplicated)
  assert.equal((content.match(/^created:/mg) || []).length, 1, 'created appears exactly once');
});

await test('write_memory: mode=replace replaces body, preserves frontmatter, updates last_updated', async () => {
  await executeWriteMemory({
    topic: 'PostgreSQL Setup',
    content: 'Replaced: connection string updated to postgres://newhost:5432/mydb',
    summary: 'Postgres connection config',
    pin: false,
    mode: 'replace',
  });
  const topicPath = path.join(getMemoryDir(), 'postgresql-setup.md');
  const content = fs.readFileSync(topicPath, 'utf8');
  assert.ok(content.includes('Replaced:'), 'new content present');
  assert.ok(!content.includes('Connection string: postgres://localhost'), 'old content gone');
  assert.ok(content.startsWith('---'), 'frontmatter intact');
  assert.ok(/last_updated: \d{4}-\d{2}-\d{2}T/.test(content), 'last_updated refreshed');
  assert.equal((content.match(/^## \d{4}-\d{2}-\d{2}/mg) || []).length, 0, 'no date heading on replace');
});

await test('write_memory: mode=replace does not duplicate content across multiple calls', async () => {
  await executeWriteMemory({
    topic: 'PostgreSQL Setup',
    content: 'Final state: postgres://finalhost:5432/mydb',
    summary: 'Postgres connection config',
    pin: false,
    mode: 'replace',
  });
  const content = fs.readFileSync(path.join(getMemoryDir(), 'postgresql-setup.md'), 'utf8');
  assert.ok(!content.includes('Replaced:'), 'previous replace body gone');
  assert.ok(content.includes('Final state:'), 'latest content present');
  assert.equal((content.match(/Final state:/g) || []).length, 1, 'no duplicate body');
});

await test('write_memory: overwrite=true (legacy) behaves same as mode=replace', async () => {
  await executeWriteMemory({
    topic: 'PostgreSQL Setup',
    content: 'Legacy overwrite: postgres://legacyhost:5432/mydb',
    summary: 'Postgres connection config',
    overwrite: true,
  });
  const content = fs.readFileSync(path.join(getMemoryDir(), 'postgresql-setup.md'), 'utf8');
  assert.ok(content.includes('Legacy overwrite:'), 'overwrite compat: new content present');
  assert.ok(!content.includes('Final state:'), 'overwrite compat: old content gone');
  assert.equal((content.match(/^## \d{4}-\d{2}-\d{2}/mg) || []).length, 0, 'no date heading');
});

await test('write_memory: pin=true adds [pin] to index', async () => {
  await executeWriteMemory({
    topic: 'Homelab Server',
    content: 'IP: 192.168.1.100',
    summary: 'Homelab server IP',
    pin: true,
  });
  const idx = readIndex();
  const line = idx.split('\n').find(l => l.includes('homelab-server.md'));
  assert.ok(line, 'entry in index');
  assert.ok(line.includes('[pin]'), '[pin] present');
});

await test('write_memory: rejects blank or structural topic names', async () => {
  for (const topic of ['', '   ', 'Bad\nTopic', 'Bad]Topic', 'Bad(Topic', '你好']) {
    const result = await executeWriteMemory({ topic, content: 'body', summary: 'summary' });
    assert.ok(result.startsWith('Invalid topic:'), `rejected ${JSON.stringify(topic)}`);
  }
});

await test('write_memory: normalizes multiline summary without forging an index entry', async () => {
  const result = await executeWriteMemory({
    topic: 'Normalized Summary',
    content: 'body',
    summary: 'first line\n- [Forged](forged.md) -- injected\nlast line',
  });
  assert.ok(result.startsWith('Created memory topic'));
  const entries = readIndexEntries();
  assert.equal(entries.filter(e => e.filename === 'forged.md').length, 0, 'no forged entry');
  const stored = entries.find(e => e.name === 'Normalized Summary');
  assert.ok(stored.summary.includes('first line - [Forged](forged.md) -- injected last line'), 'summary normalized');
});

await test('write_memory: caps summary at 500 characters', async () => {
  await executeWriteMemory({ topic: 'Capped Summary', content: 'body', summary: 'x'.repeat(600) });
  const stored = readIndexEntries().find(e => e.name === 'Capped Summary');
  assert.equal(stored.summary.length, 500, 'summary capped');
});

await test('write_memory: summary cap never splits a surrogate pair', async () => {
  const summary = 'x'.repeat(499) + '\u{1F600}'; // 500 codepoints, 501 code units
  await executeWriteMemory({ topic: 'Surrogate Cap', content: 'body', summary });
  const stored = readIndexEntries().find(e => e.name === 'Surrogate Cap');
  assert.equal(Array.from(stored.summary).length, 500, 'capped to 500 codepoints');
  assert.equal(stored.summary.codePointAt(stored.summary.length - 2), 0x1F600,
    'last codepoint is the intact emoji, not a U+FFFD replacement');
  assert.ok(!readIndex().includes('\uFFFD'), 'no replacement character persisted to MEMORY.md');
});

await test('write_memory: rejects retired last-session-recap topic (all slug variants)', async () => {
  for (const topic of ['last-session-recap', 'Last Session Recap', 'last session recap', 'LAST-SESSION-RECAP']) {
    const result = await executeWriteMemory({ topic, content: 'body', summary: 'recap' });
    assert.ok(result.startsWith('Reserved topic:'), `rejected ${JSON.stringify(topic)}`);
    assert.ok(!fs.existsSync(path.join(getMemoryDir(), 'last-session-recap.md')), 'no recap file created');
    assert.ok(!readIndexEntries().some(e => e.filename === 'last-session-recap.md'), 'no recap index entry');
  }
});

// ═══════════════════════════════════════════════════════════
// 6. pin_memory tool execute
// ═══════════════════════════════════════════════════════════

console.log('\n--- 6. pin_memory ---');

await test('pin_memory: pin an unpinned entry', async () => {
  await executeWriteMemory({
    topic: 'Redis Commands',
    content: 'FLUSHDB, KEYS *, TTL',
    summary: 'Useful Redis commands',
    pin: false,
  });
  const result = await executePinMemory({ topic: 'Redis Commands', pin: true });
  assert.ok(result.toLowerCase().includes('pinned'), 'result confirms pin');
  const idx = readIndex();
  const line = idx.split('\n').find(l => l.includes('redis-commands.md'));
  assert.ok(line.includes('[pin]'), '[pin] added');
});

await test('pin_memory: unpin a pinned entry', async () => {
  const result = await executePinMemory({ topic: 'Redis Commands', pin: false });
  assert.ok(result.toLowerCase().includes('unpinned'), 'result confirms unpin');
  const idx = readIndex();
  const line = idx.split('\n').find(l => l.includes('redis-commands.md'));
  assert.ok(!line.includes('[pin]'), '[pin] removed');
});

await test('pin_memory: already-pinned returns early', async () => {
  await executePinMemory({ topic: 'Homelab Server', pin: true }); // already pinned
  const result = await executePinMemory({ topic: 'Homelab Server', pin: true });
  assert.ok(result.includes('already pinned'), 'already pinned message');
});

// ═══════════════════════════════════════════════════════════
// 7. remove_memory tool execute
// ═══════════════════════════════════════════════════════════

console.log('\n--- 7. remove_memory ---');

await test('remove_memory: removes index entry, file stays on disk', async () => {
  await executeWriteMemory({
    topic: 'Temp Notes',
    content: 'Some temporary notes.',
    summary: 'Temp notes',
    pin: false,
  });
  const filePath = path.join(getMemoryDir(), 'temp-notes.md');
  assert.ok(fs.existsSync(filePath), 'file exists before remove');

  const result = await executeRemoveMemory({ topic: 'Temp Notes' });
  assert.ok(result.toLowerCase().includes('removed'), 'result confirms removal');

  const idx = readIndex();
  assert.ok(!idx.includes('temp-notes.md'), 'entry removed from index');
  assert.ok(fs.existsSync(filePath), 'file still on disk');
});

await test('remove_memory: pinned entry cannot be removed', async () => {
  const result = await executeRemoveMemory({ topic: 'Homelab Server' });
  assert.ok(result.toLowerCase().includes('pinned'), 'refuses pinned entry');
  const idx = readIndex();
  assert.ok(idx.includes('homelab-server.md'), 'entry still in index');
});

await test('remove_memory: unknown topic returns not-found message', async () => {
  const result = await executeRemoveMemory({ topic: 'Does Not Exist' });
  assert.ok(result.toLowerCase().includes('no entry'), 'not-found message');
});

await test('findIndexEntry: ambiguous query refuses to mutate and lists candidates', async () => {
  await executeWriteMemory({ topic: 'Zeta One', content: 'a', summary: 'first zeta' });
  await executeWriteMemory({ topic: 'Zeta Two', content: 'b', summary: 'second zeta' });
  // 'Zeta' substring-matches both -> ambiguous, no mutation
  const pinResult = await executePinMemory({ topic: 'Zeta', pin: true });
  assert.ok(pinResult.toLowerCase().includes('multiple entries match'), 'ambiguous pin message');
  assert.ok(pinResult.includes('Zeta One') && pinResult.includes('Zeta Two'), 'lists both candidates');
  const entries = readIndexEntries();
  assert.ok(!entries.find(e => e.name === 'Zeta One').pinned, 'Zeta One not mutated');
  assert.ok(!entries.find(e => e.name === 'Zeta Two').pinned, 'Zeta Two not mutated');

  const removeResult = await executeRemoveMemory({ topic: 'Zeta' });
  assert.ok(removeResult.toLowerCase().includes('multiple entries match'), 'ambiguous remove message');
  assert.ok(readIndexEntries().find(e => e.name === 'Zeta One'), 'Zeta One still present after ambiguous remove');
});

await test('findIndexEntry: exact name match wins over broader substring match', async () => {
  await executeWriteMemory({ topic: 'Zeta', content: 'exact', summary: 'exact zeta' });
  // 'Zeta' now exactly matches one entry, even though 'Zeta One'/'Zeta Two' also contain it
  const result = await executePinMemory({ topic: 'Zeta', pin: true });
  assert.ok(result.startsWith('Pinned "Zeta"'), 'exact entry pinned, not ambiguous');
  const entries = readIndexEntries();
  assert.ok(entries.find(e => e.name === 'Zeta').pinned, 'exact Zeta is pinned');
  assert.ok(!entries.find(e => e.name === 'Zeta One').pinned, 'Zeta One untouched');
  // cleanup pin so later tests are unaffected
  await executePinMemory({ topic: 'Zeta', pin: false });
});

// ═══════════════════════════════════════════════════════════
// 8. readIndexEntries / readTopicContent
// ═══════════════════════════════════════════════════════════

console.log('\n--- 8. readIndexEntries / readTopicContent ---');

await test('readIndexEntries: returns structured entries', async () => {
  const entries = readIndexEntries();
  assert.ok(Array.isArray(entries), 'returns array');
  const e = entries.find(e => e.filename === 'homelab-server.md');
  assert.ok(e, 'homelab-server entry present');
  assert.ok(e.pinned, 'entry is pinned');
  assert.ok(e.date, 'entry has date');
});

await test('readTopicContent: returns body without frontmatter', async () => {
  const body = readTopicContent('homelab-server.md');
  assert.ok(!body.startsWith('---'), 'frontmatter stripped');
  assert.ok(body.includes('192.168.1.100'), 'content present');
});

await test('readTopicContent: strips CRLF frontmatter', async () => {
  const filename = 'crlf-topic.md';
  fs.writeFileSync(path.join(getMemoryDir(), filename), '---\r\nname: "CRLF"\r\ndescription: "d"\r\n---\r\n\r\nbody line\r\n', 'utf8');
  const body = readTopicContent(filename);
  assert.ok(!body.startsWith('---'), 'CRLF frontmatter stripped');
  assert.ok(body.includes('body line'), 'body present');
  fs.unlinkSync(path.join(getMemoryDir(), filename));
});

await test('readTopicContent: missing file returns not-found message', async () => {
  const body = readTopicContent('nonexistent.md');
  assert.ok(body.includes('not found'), 'not-found message');
});

await test('readMemoryIndex: oversized index is bounded and marked truncated', async () => {
  const original = fs.readFileSync(getMemoryIndex(), 'utf8');
  const oversized = '# Memory Index\n\n' + 'x'.repeat(MAX_BYTES + 100);
  fs.writeFileSync(getMemoryIndex(), oversized, 'utf8');
  const rendered = readMemoryIndex(300);
  assert.ok(rendered.includes('memory truncated: MEMORY.md exceeds size limit'), 'size notice');
  assert.ok(Buffer.byteLength(rendered) < MAX_BYTES + 300, 'bounded prefix returned');
  fs.writeFileSync(getMemoryIndex(), original, 'utf8');
});

await test('readTopicContent: oversized topic preview is bounded and marked truncated', async () => {
  const filename = 'oversized-preview.md';
  fs.writeFileSync(path.join(getMemoryDir(), filename), '---\nname: "Oversized"\n---\n' + 'x'.repeat(MAX_BYTES + 100), 'utf8');
  const body = readTopicContent(filename);
  assert.ok(body.includes('memory truncated: topic exceeds size limit'), 'topic size notice');
  assert.ok(Buffer.byteLength(body) < MAX_BYTES + 300, 'bounded topic returned');
  fs.unlinkSync(path.join(getMemoryDir(), filename));
});

// ═══════════════════════════════════════════════════════════
// 9. writeHandoff / readHandoff
// ═══════════════════════════════════════════════════════════

console.log('\n--- 9. writeHandoff / readHandoff ---');

const fakeMessages = (texts) => texts.map(text => ({
  role: 'assistant',
  content: [{ type: 'text', text }],
}));

await test('readHandoff: returns empty string when no file', async () => {
  if (fs.existsSync(HANDOFF_FILE)) fs.unlinkSync(HANDOFF_FILE);
  assert.equal(readHandoff(), '', 'empty when missing');
});

await test('writeHandoff: creates HANDOFF.md with bullet entry', async () => {
  writeHandoff(fakeMessages(['Working on feature A', 'Editing file foo.ts']), 'manual', 3);
  assert.ok(fs.existsSync(HANDOFF_FILE), 'HANDOFF.md created');
  const content = fs.readFileSync(HANDOFF_FILE, 'utf8');
  assert.ok(content.includes('(manual)'), 'reason in entry header');
  assert.ok(content.includes('- '), 'has bullet points');
});

await test('readHandoff: returns most recent entry only', async () => {
  writeHandoff(fakeMessages(['Second compaction work']), 'threshold', 3);
  const entry = readHandoff();
  assert.ok(entry.includes('threshold'), 'most recent entry is threshold');
  assert.ok(!entry.includes('manual'), 'older manual entry not included');
});

await test('writeHandoff: prunes to handoff_keep sections', async () => {
  writeHandoff(fakeMessages(['Third']), 'manual', 2);
  writeHandoff(fakeMessages(['Fourth']), 'overflow', 2);
  const content = fs.readFileSync(HANDOFF_FILE, 'utf8');
  const sections = content.split(/(?=^## )/m).filter(s => s.trim());
  assert.equal(sections.length, 2, 'pruned to 2 sections');
});

await test('writeHandoff: keeps handoff_keep sections even beyond the tail-read window', async () => {
  if (fs.existsSync(HANDOFF_FILE)) fs.unlinkSync(HANDOFF_FILE);
  // One assistant message of 15 long lines -> one bullet-capped (~12 KiB) entry per write.
  const bigMessages = () => [{ role: 'assistant', content: [{ type: 'text',
    text: Array.from({ length: 15 }, (_, k) => `line ${k}: ` + 'a'.repeat(850)).join('\n') }] }];
  const KEEP = 6;
  for (let i = 0; i < KEEP; i++) writeHandoff(bigMessages(), 'manual', KEEP);
  const count = () => fs.readFileSync(HANDOFF_FILE, 'utf8').split(/(?=^## )/m).filter(s => s.trim()).length;
  const size = fs.statSync(HANDOFF_FILE).size;
  assert.ok(size > MAX_BYTES, `file (${size} bytes) exceeds the ${MAX_BYTES}-byte tail-read window`);
  assert.equal(count(), KEEP, `all ${KEEP} retained sections present after the file passes the window`);
  // Steady state: further rewrites must not collapse the count to the window size.
  writeHandoff(bigMessages(), 'manual', KEEP);
  assert.equal(count(), KEEP, 'steady-state section count stays at handoff_keep');
});

await test('writeHandoff: handoff_keep=0 is a no-op', async () => {
  if (fs.existsSync(HANDOFF_FILE)) fs.unlinkSync(HANDOFF_FILE);
  const status = writeHandoff(fakeMessages(['Should not write']), 'manual', 0);
  assert.ok(!fs.existsSync(HANDOFF_FILE), 'file not created when keep=0');
  assert.equal(status, 'disabled', 'returns disabled status when keep=0');
});

await test('writeHandoff: returns status distinguishing empty from written', async () => {
  if (fs.existsSync(HANDOFF_FILE)) fs.unlinkSync(HANDOFF_FILE);
  // No assistant text at all -> empty, and nothing written
  const emptyStatus = writeHandoff([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], 'manual', 3);
  assert.equal(emptyStatus, 'empty', 'no assistant text -> empty status');
  assert.ok(!fs.existsSync(HANDOFF_FILE), 'empty handoff writes nothing');
  // Only fences/headers survive filtering -> also empty
  const fencesOnly = writeHandoff(fakeMessages(['```\n# heading\n```']), 'manual', 3);
  assert.equal(fencesOnly, 'empty', 'only fences/headers -> empty status');
  // Real content -> written
  const writtenStatus = writeHandoff(fakeMessages(['Real handoff content here']), 'manual', 3);
  assert.equal(writtenStatus, 'written', 'real content -> written status');
  assert.ok(fs.existsSync(HANDOFF_FILE), 'written handoff creates the file');
});

await test('readHandoff: migrates legacy HANDOFF.md forward before reading, not just writeHandoff', async () => {
  if (fs.existsSync(HANDOFF_FILE)) fs.unlinkSync(HANDOFF_FILE);
  const legacyHandoffPath = path.join(TMP, 'memory', 'HANDOFF.md');
  fs.mkdirSync(path.dirname(legacyHandoffPath), { recursive: true });
  fs.writeFileSync(legacyHandoffPath, '## 2026-01-01T00:00:00+00:00 (manual)\n\n- Legacy handoff content\n', 'utf8');

  // readHandoff, not writeHandoff, is called first — this is exactly the pre-first-compaction
  // scenario where only the read path was previously exercised, and the old code had no
  // migration there at all (only writeHandoff did).
  const entry = readHandoff();
  assert.ok(entry.includes('Legacy handoff content'), 'legacy content surfaced on first read, before any writeHandoff call');
  assert.ok(fs.existsSync(HANDOFF_FILE), 'new-path HANDOFF.md created by the migration');
  assert.ok(fs.existsSync(legacyHandoffPath), 'legacy file still exists — never deleted');
});

await test('writeHandoff: skips non-assistant messages and empty blocks', async () => {
  if (fs.existsSync(HANDOFF_FILE)) fs.unlinkSync(HANDOFF_FILE);
  const mixed = [
    { role: 'user', content: [{ type: 'text', text: 'user message' }] },
    { role: 'assistant', content: [{ type: 'tool_call', name: 'bash', input: {} }] },
    { role: 'assistant', content: [{ type: 'text', text: 'actual work done' }] },
  ];
  writeHandoff(mixed, 'threshold', 3);
  const content = fs.readFileSync(HANDOFF_FILE, 'utf8');
  assert.ok(!content.includes('user message'), 'user message excluded');
  assert.ok(content.includes('actual work done'), 'assistant text included');
});

await test('writeHandoff: caps a single huge UTF-8 line including marker and header', async () => {
  fs.writeFileSync(HANDOFF_FILE, '');
  writeHandoff(fakeMessages(['😀'.repeat(300000)]), 'manual', 3);
  const stored = fs.readFileSync(HANDOFF_FILE, 'utf8');
  assert.ok(Buffer.byteLength(stored) <= 12 * 1024, 'entire raw entry is bounded');
  assert.ok(stored.includes('handoff truncated'), 'explicit truncation marker');
  assert.ok(!stored.includes('\uFFFD'), 'UTF-8 is not split');
});

await test('readHandoff: bounds legacy oversized entries and marks truncation', async () => {
  fs.writeFileSync(HANDOFF_FILE, '## old\n\n' + 'x'.repeat(1024 * 1024));
  const originalRead = fs.readSync;
  let bytes = 0;
  fs.readSync = (...args) => { const n = originalRead(...args); bytes += n; return n; };
  let entry;
  try { entry = readHandoff(); } finally { fs.readSync = originalRead; }
  assert.ok(bytes > 0 && bytes <= 50 * 1024, 'descriptor read is bounded');
  assert.ok(Buffer.byteLength(entry) <= 12 * 1024, 'injected entry is bounded');
  assert.ok(entry.includes('handoff truncated'), 'oversized legacy entry marked');
});

await test('readHandoff: selects the latest entry after oversized history', async () => {
  fs.writeFileSync(HANDOFF_FILE, '## old\n\n' + 'x'.repeat(1024 * 1024) + '\n## latest\n\nKeep this orientation.\n');
  assert.equal(readHandoff(), '## latest\n\nKeep this orientation.');
});

await test('handoff mutations: read bounded history and normalize retained entries', async () => {
  for (const mutate of [
    () => writeHandoff(fakeMessages(['new raw entry']), 'manual', 3),
    () => replaceLatestHandoffWithCompactionSummary('new summary', 'threshold', 3),
  ]) {
    fs.writeFileSync(HANDOFF_FILE, '## old\n\n' + 'x'.repeat(1024 * 1024) + '\n## recent\n\nRecent entry.\n');
    const originalReadFile = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      assert.notEqual(file, HANDOFF_FILE, 'mutation must not load whole handoff');
      return originalReadFile(file, ...args);
    };
    try { mutate(); } finally { fs.readFileSync = originalReadFile; }
    const stored = fs.readFileSync(HANDOFF_FILE, 'utf8');
    assert.ok(Buffer.byteLength(stored) <= 3 * 12 * 1024, 'retained entries bounded');
  }
});

await test('writeHandoff: separates a legacy entry without a final newline', async () => {
  fs.writeFileSync(HANDOFF_FILE, '## previous\n\nPrevious entry.');
  writeHandoff(fakeMessages(['Latest work.']), 'manual', 3);
  assert.ok(readHandoff().includes('Latest work.'));
  assert.ok(!readHandoff().includes('Previous entry.'), 'latest entry stays separate');
});

await test('replaceLatestHandoff: bounds multibyte summary including metadata', async () => {
  fs.writeFileSync(HANDOFF_FILE, '');
  replaceLatestHandoffWithCompactionSummary('😀'.repeat(20000), 'threshold', 3);
  const stored = fs.readFileSync(HANDOFF_FILE, 'utf8');
  assert.ok(Buffer.byteLength(stored) <= 12 * 1024, 'summary entry is bounded');
  assert.ok(stored.includes('summary truncated'));
  assert.ok(!stored.includes('\uFFFD'), 'UTF-8 is not split');
});

await test('readHandoff: preserves an entry exactly at the byte limit', async () => {
  const entry = '## boundary\n\n' + 'a'.repeat(12 * 1024 - Buffer.byteLength('## boundary\n\n'));
  fs.writeFileSync(HANDOFF_FILE, entry);
  assert.equal(readHandoff(), entry);
});

// ═══════════════════════════════════════════════════════════
// 10. searchMemory
// ═══════════════════════════════════════════════════════════

console.log('\n--- 10. searchMemory ---');

// Ensure a known topic exists for body search
await executeWriteMemory({
  topic: 'Search Test Topic',
  content: 'unique_searchable_token lives here',
  summary: 'Topic for search testing',
  pin: false,
});

await test('searchMemory: matches by index name', async () => {
  const results = searchMemory('homelab');
  assert.ok(results.length > 0, 'got results');
  assert.ok(results.some(r => r.filename === 'homelab-server.md'), 'found homelab entry');
  assert.ok(results.every(r => r.matchType === 'index' || r.matchType === 'body'), 'matchType set');
});

await test('searchMemory: matches by summary', async () => {
  const results = searchMemory('search testing');
  assert.ok(results.some(r => r.filename === 'search-test-topic.md'), 'found by summary');
  assert.equal(results.find(r => r.filename === 'search-test-topic.md')?.matchType, 'index', 'index match');
});

await test('searchMemory: matches in topic body', async () => {
  await executeWriteMemory({ topic: 'Orphan Body', content: 'This file has a unique_body_token inside.', summary: 'body search' });
  const orphan = path.join(getMemoryDir(), 'orphan-body.md');
  const results = searchMemory('unique_body_token');
  assert.ok(results.some(r => r.filename === 'orphan-body.md'), 'found in body');
  assert.equal(results.find(r => r.filename === 'orphan-body.md')?.matchType, 'body', 'matchType=body');
  fs.unlinkSync(orphan);
});

await test('searchMemory: does not search beyond the oversized topic prefix', async () => {
  const filename = 'oversized-search.md';
  fs.writeFileSync(path.join(getMemoryDir(), filename), 'x'.repeat(MAX_BYTES + 1) + 'late_only_token', 'utf8');
  assert.ok(!searchMemory('late_only_token').some(r => r.filename === filename), 'tail is not searched');
  fs.unlinkSync(path.join(getMemoryDir(), filename));
});

await test('searchMemory: no results returns empty array', async () => {
  const results = searchMemory('zzz_no_match_zzz');
  assert.deepEqual(results, [], 'empty array for no matches');
});

await test('searchMemory: index match not duplicated as body match', async () => {
  const results = searchMemory('unique_searchable_token');
  const dupes = results.filter(r => r.filename === 'search-test-topic.md');
  assert.equal(dupes.length, 1, 'no duplicate for same file');
});

await test('searchMemory: case-insensitive', async () => {
  const results = searchMemory('HOMELAB');
  assert.ok(results.some(r => r.filename === 'homelab-server.md'), 'case-insensitive match');
});

// ═══════════════════════════════════════════════════════════
// 11. autoResumeAfterThreshold / detectIncompleteTask
// ═══════════════════════════════════════════════════════════

console.log('\n--- 11. autoResumeAfterThreshold / detectIncompleteTask ---');

await test('parseRules: autoResumeAfterThreshold defaults to false', async () => {
  if (fs.existsSync(MEMORY_RULES)) fs.unlinkSync(MEMORY_RULES);
  const r = parseRules();
  assert.equal(r.autoResumeAfterThreshold, DEFAULT_AUTO_RESUME_AFTER_THRESHOLD, 'default false');
});

await test('parseRules: autoResumeAfterThreshold=true from JSONC', async () => {
  writeRules('{ "auto_resume_after_threshold_compaction": true }');
  const r = parseRules();
  assert.equal(r.autoResumeAfterThreshold, true, 'should parse true');
});

await test('parseRules: autoResumeAfterThreshold=false from JSONC', async () => {
  writeRules('{ "auto_resume_after_threshold_compaction": false }');
  const r = parseRules();
  assert.equal(r.autoResumeAfterThreshold, false, 'should parse false');
});

await test('detectIncompleteTask: finds "need to"', async () => {
  assert.ok(detectIncompleteTask('I need to check the logs next'), 'found need to');
});

await test('detectIncompleteTask: finds "waiting for"', async () => {
  assert.ok(detectIncompleteTask('Waiting for user input before proceeding'), 'found waiting for');
});

await test('detectIncompleteTask: finds "pending"', async () => {
  assert.ok(detectIncompleteTask('Pending migration, not done yet'), 'found pending');
});

await test('detectIncompleteTask: finds "not done"', async () => {
  assert.ok(detectIncompleteTask('This is not done, incomplete work'), 'found not done');
});

await test('detectIncompleteTask: finds "incomplete"', async () => {
  assert.ok(detectIncompleteTask('The task is incomplete and unfinished'), 'found incomplete');
});

await test('detectIncompleteTask: finds "unfinished"', async () => {
  assert.ok(detectIncompleteTask('Unfinished work, need to continue'), 'found unfinished');
});

await test('detectIncompleteTask: no keywords returns false', async () => {
  assert.equal(detectIncompleteTask('I have completed the task. Results are ready.'), false, 'no match');
});

await test('detectIncompleteTask: case-insensitive', async () => {
  assert.ok(detectIncompleteTask('NEED TO check something'), 'case-insensitive');
});

await test('detectIncompleteTask: complex handoff text', async () => {
  const complex = [
    'I have analyzed the logs and found the issue.',
    'Need to verify the database connection next, then run the migration.',
    'Should check the backup status before proceeding.',
  ].join('\n');
  assert.ok(detectIncompleteTask(complex), 'found in complex text');
});

await test('detectIncompleteTask: completed recap with generic sequencing words is false', async () => {
  const recap = 'Investigated the issue, then ran the tests. They should pass; next, documented the result. All requested work is complete.';
  assert.equal(detectIncompleteTask(recap), false);
});

await test('detectIncompleteTask: recognizes the structured "next step" phrase', async () => {
  assert.ok(detectIncompleteTask('The next step is to deploy after approval.'), 'found next step');
});

await test('decideCompactionAction: completed recap does not send fallback continue', async () => {
  const rules = { consolidateOnCompact: false, autoResumeAfterThreshold: false };
  const recap = 'Then I ran tests, should be good. Next I documented the result. Task complete.';
  assert.equal(decideCompactionAction(rules, recap).action, 'none');
});

await test('decideCompactionAction: consolidateOnCompact wins over everything', async () => {
  const r = decideCompactionAction({ consolidateOnCompact: true, autoResumeAfterThreshold: true }, 'need to finish');
  assert.equal(r.action, 'consolidate', 'consolidate takes priority');
});

await test('decideCompactionAction: autoResumeAfterThreshold returns continue', async () => {
  const r = decideCompactionAction({ consolidateOnCompact: false, autoResumeAfterThreshold: true }, '');
  assert.equal(r.action, 'continue', 'unconditional continue nudge');
});

await test('decideCompactionAction: handoff-aware continue when incomplete work detected', async () => {
  const r = decideCompactionAction({ consolidateOnCompact: false, autoResumeAfterThreshold: false }, 'need to run the migration next');
  assert.equal(r.action, 'continue', 'handoff signals incomplete -> continue');
});

await test('decideCompactionAction: none when nothing enabled and handoff looks complete', async () => {
  const r = decideCompactionAction({ consolidateOnCompact: false, autoResumeAfterThreshold: false }, 'All tasks completed. Results delivered.');
  assert.equal(r.action, 'none', 'no nudge when idle config and complete handoff');
});

await test('decideCompactionAction: none when handoff is empty', async () => {
  const r = decideCompactionAction({ consolidateOnCompact: false, autoResumeAfterThreshold: false }, '');
  assert.equal(r.action, 'none', 'empty handoff -> no nudge');
});

// ═══════════════════════════════════════════════════════════
// 12. consolidate_on_compact
// ═══════════════════════════════════════════════════════════

console.log('\n--- 12. consolidate_on_compact ---');

await test('parseRules: consolidateOnCompact defaults to false', async () => {
  if (fs.existsSync(MEMORY_RULES)) fs.unlinkSync(MEMORY_RULES);
  const r = parseRules();
  assert.equal(r.consolidateOnCompact, DEFAULT_CONSOLIDATE_ON_COMPACT, 'default false');
});

await test('parseRules: consolidateOnCompact=true from JSONC', async () => {
  writeRules('{ "consolidate_on_compact": true }');
  const r = parseRules();
  assert.equal(r.consolidateOnCompact, true, 'should parse true');
});

await test('parseRules: consolidateOnCompact=false from JSONC', async () => {
  writeRules('{ "consolidate_on_compact": false }');
  const r = parseRules();
  assert.equal(r.consolidateOnCompact, false, 'should parse false');
});

// ═══════════════════════════════════════════════════════════
// 13. consolidation prompt builders (rules-driven)
// ═══════════════════════════════════════════════════════════

console.log('\n--- 13. consolidation prompt builders ---');

const SAMPLE_RULES_MD = renderRulesToMarkdown({
  alwaysPersist: ['A verified deployment fact'],
  neverPersist: ['Ephemeral task state'],
  alwaysAsk: [],
});

await test('buildCompactionConsolidationPrompt: includes summary and rendered rules', async () => {
  const summary = 'We implemented the memory consolidation feature.';
  const prompt = buildCompactionConsolidationPrompt(summary, SAMPLE_RULES_MD);
  assert.ok(prompt.includes(summary), 'contains the summary');
  assert.ok(prompt.includes('A verified deployment fact'), 'embeds current always_persist rule');
  assert.ok(prompt.includes('Ephemeral task state'), 'embeds current never_persist rule');
});

await test('buildConsolidationPrompt: includes rendered rules, no summary needed', async () => {
  const prompt = buildConsolidationPrompt(SAMPLE_RULES_MD);
  assert.ok(prompt.includes('A verified deployment fact'), 'embeds current rules');
});

await test('consolidation prompts prohibit the retired recap and drop the old narrative instruction', async () => {
  for (const prompt of [buildConsolidationPrompt(SAMPLE_RULES_MD), buildCompactionConsolidationPrompt('s', SAMPLE_RULES_MD)]) {
    assert.ok(/last-session-recap/.test(prompt), 'names the retired topic in the prohibition');
    assert.ok(!/3-5 sentence/.test(prompt), 'no old 3-5 sentence narrative instruction');
    assert.ok(!/call write_memory with topic "last-session-recap"/.test(prompt), 'no recap write instruction');
    assert.ok(/do not write a session recap/i.test(prompt), 'explicitly prohibits a session recap');
  }
});

await test('consolidation prompts reflect edits to the rules (uses current rendering, not a static policy)', async () => {
  const customMd = renderRulesToMarkdown({ alwaysPersist: ['UNIQUE_RULE_TOKEN_XYZ'], neverPersist: [], alwaysAsk: [] });
  assert.ok(buildConsolidationPrompt(customMd).includes('UNIQUE_RULE_TOKEN_XYZ'), 'manual builder reflects current rules');
  assert.ok(buildCompactionConsolidationPrompt('s', customMd).includes('UNIQUE_RULE_TOKEN_XYZ'), 'compaction builder reflects current rules');
});

console.log('\n--- 14. shared_dir / legacy fallback / carry-over / lock / atomic writes ---');

const LEGACY_DIR_PATH = path.join(TMP, 'memory');
const LEGACY_RULES_PATH = path.join(LEGACY_DIR_PATH, 'RULES.jsonc');
const LEGACY_RULES_BACKUP_PATH = path.join(LEGACY_DIR_PATH, 'RULES.jsonc.bak');
const SHARED_DIR_PATH = path.join(SHARED_HOME, '.agents', 'memory');

await test('shared_dir defaults to false', async () => {
  if (fs.existsSync(MEMORY_RULES)) fs.unlinkSync(MEMORY_RULES);
  const r = parseRules();
  assert.equal(r.sharedDir, false, 'default false');
});

await test('shared_dir=true from JSONC', async () => {
  writeRules('{ "shared_dir": true }');
  const r = parseRules();
  assert.equal(r.sharedDir, true, 'should parse true');
});

await test('shared_dir=false from JSONC', async () => {
  writeRules('{ "shared_dir": false }');
  const r = parseRules();
  assert.equal(r.sharedDir, false, 'should parse false');
});

await test('legacy RULES.jsonc fallback: backs up, copies forward, original untouched', async () => {
  if (fs.existsSync(MEMORY_RULES)) fs.unlinkSync(MEMORY_RULES);
  if (fs.existsSync(LEGACY_RULES_BACKUP_PATH)) fs.unlinkSync(LEGACY_RULES_BACKUP_PATH);
  fs.mkdirSync(LEGACY_DIR_PATH, { recursive: true });
  const legacyContent = '{ "max_lines": 123, "shared_dir": false }';
  fs.writeFileSync(LEGACY_RULES_PATH, legacyContent, 'utf8');

  const r = parseRules();
  assert.equal(r.maxLines, 123, 'reads values from legacy file');
  assert.ok(fs.existsSync(MEMORY_RULES), 'new memory.jsonc created');
  assert.ok(fs.existsSync(LEGACY_RULES_BACKUP_PATH), 'backup created before copy');
  assert.equal(fs.readFileSync(LEGACY_RULES_BACKUP_PATH, 'utf8'), legacyContent, 'backup matches original');
  assert.ok(fs.existsSync(LEGACY_RULES_PATH), 'original legacy file still exists');
  assert.equal(fs.readFileSync(LEGACY_RULES_PATH, 'utf8'), legacyContent, 'original legacy file unchanged');
});

await test('getMemoryDir resolves to legacy dir when shared_dir=false', async () => {
  writeRules('{ "shared_dir": false }');
  assert.equal(getMemoryDir(), LEGACY_DIR_PATH, 'resolves to legacy dir');
});

await test('local carry-over: enabling shared_dir merges into shared, never deletes legacy files', async () => {
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  _resetCarryOver();
  await executeWriteMemory({ topic: 'Carryover Fixture', content: 'carry me over', summary: 'fixture' });
  // Use index entries (not raw dir listing) — mergeLocalIntoSharedDir only copies indexed+present files
  const localIndexRaw = fs.readFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'), 'utf8');
  const localEntries = localIndexRaw.split('\n').map(parseIndexLine).filter(Boolean)
    .filter(e => fs.existsSync(path.join(LEGACY_DIR_PATH, e.filename)));
  const contentsBefore = new Map(localEntries.map(e => [e.filename, fs.readFileSync(path.join(LEGACY_DIR_PATH, e.filename), 'utf8')]));

  writeRules('{ "shared_dir": true }');
  const resolved = getMemoryDir();
  assert.equal(resolved, SHARED_DIR_PATH, 'resolves to shared dir once enabled');
  assert.ok(!fs.existsSync(path.join(SHARED_DIR_PATH, 'HANDOFF.md')), 'HANDOFF.md is not copied to the shared dir');

  const sharedIndexRaw = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8');
  for (const e of localEntries) {
    assert.ok(fs.existsSync(path.join(SHARED_DIR_PATH, e.filename)), `shared dir contains ${e.filename}`);
    assert.equal(fs.readFileSync(path.join(SHARED_DIR_PATH, e.filename), 'utf8'), contentsBefore.get(e.filename), `${e.filename} copied byte-for-byte`);
    assert.ok(sharedIndexRaw.includes(e.filename), `shared MEMORY.md has entry for ${e.filename}`);
    assert.ok(fs.existsSync(path.join(LEGACY_DIR_PATH, e.filename)), `legacy ${e.filename} still exists`);
    assert.equal(fs.readFileSync(path.join(LEGACY_DIR_PATH, e.filename), 'utf8'), contentsBefore.get(e.filename), `legacy ${e.filename} unchanged`);
  }
});

await test('cross-tool merge: no-collision — foreign shared content and local content coexist', async () => {
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  _resetCarryOver();
  // Pre-seed shared dir as if another tool (e.g. openclaude-memory) already wrote there
  fs.mkdirSync(SHARED_DIR_PATH, { recursive: true });
  fs.writeFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'),
    '# Memory Index\n\n- [Foreign Topic](foreign-topic.md) 2026-01-01 -- from another tool\n', 'utf8');
  fs.writeFileSync(path.join(SHARED_DIR_PATH, 'foreign-topic.md'), 'foreign content', 'utf8');

  writeRules('{ "shared_dir": true }');
  getMemoryDir(); // triggers merge

  const sharedIndex = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8');
  assert.ok(sharedIndex.includes('foreign-topic.md'), 'pre-existing foreign entry preserved');
  // Only check files that are indexed in local MEMORY.md and present on disk
  const localIndexRaw2 = fs.readFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'), 'utf8');
  const localEntries2 = localIndexRaw2.split('\n').map(parseIndexLine).filter(Boolean)
    .filter(e => fs.existsSync(path.join(LEGACY_DIR_PATH, e.filename)));
  for (const e of localEntries2) {
    assert.ok(fs.existsSync(path.join(SHARED_DIR_PATH, e.filename)), `local topic ${e.filename} merged into shared`);
    assert.ok(sharedIndex.includes(e.filename), `shared index contains entry for ${e.filename}`);
  }
  assert.ok(fs.existsSync(path.join(SHARED_DIR_PATH, 'foreign-topic.md')), 'foreign topic file untouched');
  assert.equal(fs.readFileSync(path.join(SHARED_DIR_PATH, 'foreign-topic.md'), 'utf8'), 'foreign content', 'foreign content byte-identical');
});

await test('cross-tool merge: identical-content collision is a no-op (no -opim file created)', async () => {
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  _resetCarryOver();
  // Use the first entry from the local index as our collision candidate
  const localIndexRaw3 = fs.readFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'), 'utf8');
  const localEntries3 = localIndexRaw3.split('\n').map(parseIndexLine).filter(Boolean)
    .filter(e => fs.existsSync(path.join(LEGACY_DIR_PATH, e.filename)));
  const candidate = localEntries3[0];
  const identicalContent = fs.readFileSync(path.join(LEGACY_DIR_PATH, candidate.filename), 'utf8');
  fs.mkdirSync(SHARED_DIR_PATH, { recursive: true });
  // Pre-seed shared dir with the file AND an index entry — simulates another tool already having this content
  fs.writeFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'),
    `# Memory Index\n\n- [${candidate.name}](${candidate.filename}) 2026-01-01 -- already here\n`, 'utf8');
  fs.writeFileSync(path.join(SHARED_DIR_PATH, candidate.filename), identicalContent, 'utf8');

  writeRules('{ "shared_dir": true }');
  getMemoryDir();

  const suffixed = candidate.filename.replace(/\.md$/, '-opim.md');
  assert.ok(!fs.existsSync(path.join(SHARED_DIR_PATH, suffixed)), 'no -opim file when content is identical');
  const sharedIndex = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8');
  assert.equal((sharedIndex.match(new RegExp(candidate.filename.replace('.', '\\.'), 'g')) || []).length, 1,
    'exactly one index entry for the file — no duplicate from the no-op');
});

await test('cross-tool merge: differing-content collision renames local file with -opim suffix', async () => {
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  _resetCarryOver();
  const localTopics = fs.readdirSync(LEGACY_DIR_PATH).filter(f => f.endsWith('.md') && f !== 'MEMORY.md' && f !== 'HANDOFF.md');
  const localFilename = localTopics[0];
  const localContent = fs.readFileSync(path.join(LEGACY_DIR_PATH, localFilename), 'utf8');
  const foreignContent = 'completely different content from another tool';
  fs.mkdirSync(SHARED_DIR_PATH, { recursive: true });
  fs.writeFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'),
    `# Memory Index\n\n- [Foreign Same Name](${localFilename}) 2026-01-01 -- foreign\n`, 'utf8');
  fs.writeFileSync(path.join(SHARED_DIR_PATH, localFilename), foreignContent, 'utf8'); // same name, different content

  writeRules('{ "shared_dir": true }');
  getMemoryDir();

  const suffixed = localFilename.replace(/\.md$/, '-opim.md');
  assert.ok(fs.existsSync(path.join(SHARED_DIR_PATH, suffixed)), 'local content copied as -opim file');
  assert.equal(fs.readFileSync(path.join(SHARED_DIR_PATH, suffixed), 'utf8'), localContent, '-opim file has local content');
  assert.equal(fs.readFileSync(path.join(SHARED_DIR_PATH, localFilename), 'utf8'), foreignContent, 'original foreign file untouched');
  const sharedIndex = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8');
  assert.ok(sharedIndex.includes(suffixed), 'shared index entry points to -opim filename');
  assert.ok(sharedIndex.includes(localFilename), 'original foreign entry still in index');
});

await test('cross-tool merge: idempotent on repeat — no -opim-2 or duplicate entries on second run', async () => {
  // Reuse shared dir state from previous test (has both localFilename and -opim file)
  _resetCarryOver();
  const localTopics = fs.readdirSync(LEGACY_DIR_PATH).filter(f => f.endsWith('.md') && f !== 'MEMORY.md' && f !== 'HANDOFF.md');
  const suffixed = localTopics[0].replace(/\.md$/, '-opim.md');
  const indexBefore = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8');
  const filesBefore = fs.readdirSync(SHARED_DIR_PATH);

  writeRules('{ "shared_dir": true }');
  getMemoryDir(); // second run

  const indexAfter = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8');
  const filesAfter = fs.readdirSync(SHARED_DIR_PATH);
  const bump = localTopics[0].replace(/\.md$/, '-opim-2.md');
  assert.ok(!fs.existsSync(path.join(SHARED_DIR_PATH, bump)), 'no -opim-2 file on repeat run');
  assert.equal(filesAfter.length, filesBefore.length, 'no new files created on repeat run');
  assert.equal((indexAfter.match(new RegExp(suffixed.replace('.', '\\.'), 'g')) || []).length,
    (indexBefore.match(new RegExp(suffixed.replace('.', '\\.'), 'g')) || []).length,
    '-opim entry count unchanged on repeat');
});

await test('cross-tool merge: orphaned local index entry (no backing file) is skipped', async () => {
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  _resetCarryOver();
  // Plant a MEMORY.md entry that points to a missing topic file
  const orphanFilename = 'orphan-topic.md';
  const realLocalIndex = fs.readFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'), 'utf8');
  fs.writeFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'),
    realLocalIndex.trimEnd() + `\n- [Orphan](${orphanFilename}) 2026-01-01 -- orphan\n`, 'utf8');
  // Do NOT create orphan-topic.md

  fs.mkdirSync(SHARED_DIR_PATH, { recursive: true });
  fs.writeFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), '# Memory Index\n\n', 'utf8');
  writeRules('{ "shared_dir": true }');
  getMemoryDir();

  assert.ok(!fs.existsSync(path.join(SHARED_DIR_PATH, orphanFilename)), 'orphaned topic file not created in shared dir');
  const sharedIndex = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8');
  assert.ok(!sharedIndex.includes(orphanFilename), 'orphaned entry not in shared index');
  // Restore clean local index for subsequent tests
  fs.writeFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'), realLocalIndex, 'utf8');
});

await test('local carry-over runs only once: new legacy-only entries are not retroactively copied', async () => {
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  _resetCarryOver();
  // First carry-over fires here
  writeRules('{ "shared_dir": true }');
  getMemoryDir();
  // Now write new entries to legacy (shared_dir off) — these must NOT appear in shared after re-enabling
  writeRules('{ "shared_dir": false }');
  await executeWriteMemory({ topic: 'Legacy Only Entry', content: 'stays in legacy', summary: 'legacy-only' });
  await executeWriteMemory({ topic: 'Legacy Only Entry 2', content: 'also stays', summary: 'legacy-only-2' });
  writeRules('{ "shared_dir": true }');
  getMemoryDir(); // would re-trigger carry-over if the guard were broken
  assert.ok(!fs.existsSync(path.join(SHARED_DIR_PATH, 'legacy-only-entry.md')), 'not copied — carry-over already ran once');
  assert.ok(!fs.existsSync(path.join(SHARED_DIR_PATH, 'legacy-only-entry-2.md')), 'not copied — carry-over already ran once');
});

await test('lock: concurrent writes are serialized without corrupting the index', async () => {
  writeRules('{ "shared_dir": false }');
  await Promise.all([
    executeWriteMemory({ topic: 'Concurrent A', content: 'a', summary: 'a' }),
    executeWriteMemory({ topic: 'Concurrent B', content: 'b', summary: 'b' }),
  ]);
  const entries = readIndexEntries();
  assert.ok(entries.some(e => e.filename === 'concurrent-a.md'), 'entry A present');
  assert.ok(entries.some(e => e.filename === 'concurrent-b.md'), 'entry B present');
  const raw = readIndex();
  assert.equal((raw.match(/concurrent-a\.md/g) || []).length, 1, 'A appears exactly once — no corrupted duplicate');
  assert.equal((raw.match(/concurrent-b\.md/g) || []).length, 1, 'B appears exactly once — no corrupted duplicate');
});

await test('lock: a stale lock is reclaimed instead of blocking forever', async () => {
  const memoryDir = getMemoryDir();
  const lockPath = path.join(memoryDir, '.lock');
  fs.writeFileSync(lockPath, '999999', { flag: 'w' }); // simulate a crashed holder's lock
  const staleTime = Date.now() / 1000 - 60; // 60s old, well past the 10s staleness threshold
  fs.utimesSync(lockPath, staleTime, staleTime);

  const result = await executeWriteMemory({ topic: 'Stale Lock Test', content: 'x', summary: 'x' });
  assert.ok(result.includes('Stale Lock Test'), 'write completed — stale lock was stolen, not blocked on');
});

await test('atomic write: no leftover temp file after a successful write', async () => {
  await executeWriteMemory({ topic: 'Atomic Check', content: 'x', summary: 'x' });
  const memoryDir = getMemoryDir();
  const leftovers = fs.readdirSync(memoryDir).filter(f => f.includes('.tmp-'));
  assert.equal(leftovers.length, 0, 'no .tmp- files remain');
});

// ═══════════════════════════════════════════════════════════
// 15. retireRecapEntries — one-time recap index cleanup
// ═══════════════════════════════════════════════════════════

console.log('\n--- 15. retireRecapEntries ---');

await test('retireRecapEntries: removes recap index line from local + shared, preserves files', async () => {
  for (const dir of [LEGACY_DIR_PATH, SHARED_DIR_PATH]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'MEMORY.md'),
      '# Memory Index\n\n- [Keep Me](keep-me.md) 2026-01-01 -- durable\n- [last-session-recap](last-session-recap.md) 2026-01-02 -- recap\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'last-session-recap.md'), '---\nname: last-session-recap\n---\nbody', 'utf8');
    fs.writeFileSync(path.join(dir, 'keep-me.md'), '---\nname: Keep Me\n---\nbody', 'utf8');
  }

  await retireRecapEntries();

  for (const dir of [LEGACY_DIR_PATH, SHARED_DIR_PATH]) {
    const idx = fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8');
    assert.ok(!idx.includes('last-session-recap.md'), `recap line removed from ${dir}`);
    assert.ok(idx.includes('keep-me.md'), `durable line preserved in ${dir}`);
    assert.ok(fs.existsSync(path.join(dir, 'last-session-recap.md')), `recap file preserved on disk in ${dir}`);
  }
});

await test('retireRecapEntries: idempotent and a no-op when no recap entry exists', async () => {
  const before = fs.readFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'), 'utf8');
  await retireRecapEntries();
  const after = fs.readFileSync(path.join(LEGACY_DIR_PATH, 'MEMORY.md'), 'utf8');
  assert.equal(after, before, 'second run changes nothing');
});

// ═══════════════════════════════════════════════════════════
// 16. replaceLatestHandoffWithCompactionSummary
// ═══════════════════════════════════════════════════════════

console.log('\n--- 16. replaceLatestHandoffWithCompactionSummary ---');

// Isolate from the section-9 legacy-migration fixture: migrateLegacyHandoff() re-hydrates
// TMP/memory/HANDOFF.md whenever HANDOFF_FILE is missing, so clear both for exact-count tests.
const LEGACY_HANDOFF_PATH = path.join(TMP, 'memory', 'HANDOFF.md');
function clearHandoffs() {
  if (fs.existsSync(HANDOFF_FILE)) fs.unlinkSync(HANDOFF_FILE);
  if (fs.existsSync(LEGACY_HANDOFF_PATH)) fs.unlinkSync(LEGACY_HANDOFF_PATH);
}

await test('replaceLatestHandoff: replaces the raw pre-compaction entry with one summary section', async () => {
  clearHandoffs();
  writeHandoff(fakeMessages(['raw pre-compaction assistant bullet ZZZ']), 'threshold', 3);
  const status = replaceLatestHandoffWithCompactionSummary('Summary body line one.', 'threshold', 3);
  assert.equal(status, 'written', 'returns written');
  const content = fs.readFileSync(HANDOFF_FILE, 'utf8');
  const topLevel = content.split('\n').filter(l => /^## /.test(l));
  assert.equal(topLevel.length, 1, 'exactly one top-level section');
  assert.ok(/^## .*Consolidation \(threshold\)/m.test(content), 'labelled consolidation header');
  assert.ok(content.includes('Summary body line one.'), 'summary body present');
  assert.ok(!content.includes('raw pre-compaction assistant bullet ZZZ'), 'raw handoff replaced, not appended');
});

await test('replaceLatestHandoff: readHandoff returns the full summary section', async () => {
  const entry = readHandoff();
  assert.ok(entry.includes('Summary body line one.'), 'readHandoff returns the summary');
  assert.ok(/Consolidation \(threshold\)/.test(entry), 'header included');
});

await test('replaceLatestHandoff: demotes embedded ## headings so the section is not split', async () => {
  clearHandoffs();
  const summary = '## Goal\ndo the thing\n## Done\nfinished part';
  replaceLatestHandoffWithCompactionSummary(summary, 'threshold', 3);
  const content = fs.readFileSync(HANDOFF_FILE, 'utf8');
  const topLevel = content.split('\n').filter(l => /^## /.test(l));
  assert.equal(topLevel.length, 1, 'embedded ## headings demoted, only our header is top-level');
  assert.ok(content.includes('### Goal') && content.includes('### Done'), 'headings demoted to ###');
  // readHandoff returns the whole section including its own top-level header, plus demoted body
  assert.equal(readHandoff().split('\n').filter(l => /^## /.test(l)).length, 1, 'only the section header is top-level');
});

await test('replaceLatestHandoff: caps oversized summary and marks truncation', async () => {
  clearHandoffs();
  const huge = 'x'.repeat(20000);
  replaceLatestHandoffWithCompactionSummary(huge, 'threshold', 3);
  const content = fs.readFileSync(HANDOFF_FILE, 'utf8');
  assert.ok(Buffer.byteLength(content) < 14000, 'entry bounded');
  assert.ok(content.includes('summary truncated'), 'truncation marker present');
});

await test('replaceLatestHandoff: handoff_keep=0 is disabled and writes nothing', async () => {
  clearHandoffs();
  const status = replaceLatestHandoffWithCompactionSummary('body', 'threshold', 0);
  assert.equal(status, 'disabled', 'returns disabled');
  assert.ok(!fs.existsSync(HANDOFF_FILE), 'no file created when keep=0');
});

await test('replaceLatestHandoff: prunes to handoff_keep sections across repeated compactions', async () => {
  clearHandoffs();
  replaceLatestHandoffWithCompactionSummary('first', 'threshold', 2);
  writeHandoff(fakeMessages(['raw second']), 'threshold', 2);
  replaceLatestHandoffWithCompactionSummary('second', 'threshold', 2);
  writeHandoff(fakeMessages(['raw third']), 'threshold', 2);
  replaceLatestHandoffWithCompactionSummary('third', 'threshold', 2);
  const content = fs.readFileSync(HANDOFF_FILE, 'utf8');
  const topLevel = content.split('\n').filter(l => /^## /.test(l));
  assert.equal(topLevel.length, 2, 'pruned to handoff_keep sections');
  assert.ok(content.includes('second') && content.includes('third'), 'keeps the two most recent');
  assert.ok(!content.includes('first'), 'oldest pruned');
});

// ═══════════════════════════════════════════════════════════
// 17. safe flat-file candidates
// ═══════════════════════════════════════════════════════════

console.log('\n--- 17. safe flat-file candidates ---');

await test('parseIndexLine: rejects hidden and reserved topic filenames', async () => {
  assert.equal(parseIndexLine('- [Hidden](.hidden.md) 2026-01-01 -- x'), null);
  assert.equal(parseIndexLine('- [Index](MEMORY.md) 2026-01-01 -- x'), null);
  assert.equal(parseIndexLine('- [Index](memory.md) 2026-01-01 -- x'), null);
});

await test('write_memory: rejects MEMORY because it is the index', async () => {
  writeRules('{ "shared_dir": false }');
  const index = fs.readFileSync(getMemoryIndex(), 'utf8');
  try {
    const result = await executeWriteMemory({ topic: 'MEMORY', content: 'must not overwrite index', summary: 'index' });
    assert.ok(result.startsWith('Invalid topic:'), 'reserved index topic rejected');
  } finally {
    fs.writeFileSync(getMemoryIndex(), index, 'utf8');
  }
});

await test('topic reads and search ignore symbolic links', async () => {
  writeRules('{ "shared_dir": false }');
  const outside = path.join(TMP, 'outside.md');
  const linked = path.join(getMemoryDir(), 'linked.md');
  fs.writeFileSync(outside, 'outside_only_token', 'utf8');
  try {
    fs.symlinkSync(outside, linked);
  } catch (err) {
    if (err.code === 'EPERM') return;
    throw err;
  }
  try {
    assert.ok(readTopicContent('linked.md').includes('not found'), 'linked topic is not read');
    assert.ok(!searchMemory('outside_only_token').some(r => r.filename === 'linked.md'), 'linked topic is not searched');
  } finally {
    fs.unlinkSync(linked);
  }
});

// ═══════════════════════════════════════════════════════════
// 18. strict shared locking
// ═══════════════════════════════════════════════════════════

console.log('\n--- 18. strict shared locking ---');

await test('shared write refuses an old lock held by a live process', async () => {
  writeRules('{ "shared_dir": true }');
  getMemoryDir(); // complete carry-over before introducing contention
  const lockPath = path.join(SHARED_DIR_PATH, '.lock');
  fs.writeFileSync(lockPath, `${process.pid}\t${Date.now()}`, 'utf8');
  const old = Date.now() / 1000 - 60;
  fs.utimesSync(lockPath, old, old);
  try {
    const result = await executeWriteMemory({ topic: 'Live Lock', content: 'x', summary: 'x' });
    assert.ok(result.includes('busy'), 'live shared lock is not stolen');
  } finally {
    try { fs.unlinkSync(lockPath); } catch {}
  }
});

await test('shared carry-over does not merge while a live lock is held', async () => {
  writeRules('{ "shared_dir": false }');
  await executeWriteMemory({ topic: 'Locked Carryover', content: 'local', summary: 'local' });
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  fs.mkdirSync(SHARED_DIR_PATH, { recursive: true });
  _resetCarryOver();
  const lockPath = path.join(SHARED_DIR_PATH, '.lock');
  fs.writeFileSync(lockPath, `${process.pid}\t${Date.now()}`, 'utf8');
  const old = Date.now() / 1000 - 60;
  fs.utimesSync(lockPath, old, old);
  try {
    writeRules('{ "shared_dir": true }');
    getMemoryDir();
    assert.ok(!fs.existsSync(path.join(LEGACY_DIR_PATH, '.shared-dir-migrated')), 'failed carry-over has no sentinel');
    assert.ok(!fs.existsSync(path.join(SHARED_DIR_PATH, 'locked-carryover.md')), 'locked carry-over does not copy topics');
  } finally {
    try { fs.unlinkSync(lockPath); } catch {}
  }
});

// ═══════════════════════════════════════════════════════════
// 19. shared removal tombstones
// ═══════════════════════════════════════════════════════════

console.log('\n--- 19. shared removal tombstones ---');

await test('shared removal writes and re-storing clears openclaude tombstones', async () => {
  writeRules('{ "shared_dir": true }');
  getMemoryDir();
  const removed = path.join(SHARED_DIR_PATH, '.ocl-removed');
  fs.rmSync(removed, { force: true });
  await executeWriteMemory({ topic: 'Shared Removed', content: 'keep file', summary: 'shared' });
  const result = await executeRemoveMemory({ topic: 'Shared Removed' });
  assert.ok(result.startsWith('Removed'), 'shared entry removed from index');
  assert.ok(fs.readFileSync(removed, 'utf8').split('\n').includes('shared-removed.md'), 'shared removal tombstoned');
  assert.ok(fs.existsSync(path.join(SHARED_DIR_PATH, 'shared-removed.md')), 'topic file preserved');
  await executeWriteMemory({ topic: 'Shared Removed', content: 'restore', summary: 'shared' });
  assert.ok(!fs.readFileSync(removed, 'utf8').split('\n').includes('shared-removed.md'), 're-store clears tombstone');
});

await test('local removal does not create openclaude tombstones', async () => {
  writeRules('{ "shared_dir": false }');
  const removed = path.join(LEGACY_DIR_PATH, '.ocl-removed');
  fs.rmSync(removed, { force: true });
  await executeWriteMemory({ topic: 'Local Removed', content: 'keep file', summary: 'local' });
  await executeRemoveMemory({ topic: 'Local Removed' });
  assert.ok(!fs.existsSync(removed), 'local removal does not use shared metadata');
});

// ═══════════════════════════════════════════════════════════
// 20. flat-file index integrity
// ═══════════════════════════════════════════════════════════

console.log('\n--- 20. flat-file index integrity ---');

await test('slug collisions allocate a distinct topic file', async () => {
  writeRules('{ "shared_dir": false }');
  await executeWriteMemory({ topic: 'Slug Collision!', content: 'first', summary: 'first' });
  await executeWriteMemory({ topic: 'Slug Collision', content: 'second', summary: 'second' });
  const entries = readIndexEntries();
  assert.ok(entries.some(e => e.filename === 'slug-collision.md' && e.name === 'Slug Collision!'));
  assert.ok(entries.some(e => e.filename === 'slug-collision-2.md' && e.name === 'Slug Collision'));
  assert.ok(fs.readFileSync(path.join(LEGACY_DIR_PATH, 'slug-collision.md'), 'utf8').includes('first'));
  assert.ok(fs.readFileSync(path.join(LEGACY_DIR_PATH, 'slug-collision-2.md'), 'utf8').includes('second'));
});

await test('carry-over indexes an identical shared topic missing from its index', async () => {
  writeRules('{ "shared_dir": false }');
  const localEntries = readIndexEntries();
  const candidate = localEntries.find(e => e.filename !== 'MEMORY.md');
  const localFile = path.join(LEGACY_DIR_PATH, candidate.filename);
  fs.rmSync(SHARED_DIR_PATH, { recursive: true, force: true });
  fs.mkdirSync(SHARED_DIR_PATH, { recursive: true });
  fs.writeFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), '# Memory Index\n\n', 'utf8');
  fs.copyFileSync(localFile, path.join(SHARED_DIR_PATH, candidate.filename));
  _resetCarryOver();
  writeRules('{ "shared_dir": true }');
  getMemoryDir();
  const lines = fs.readFileSync(path.join(SHARED_DIR_PATH, 'MEMORY.md'), 'utf8').split('\n');
  assert.equal(lines.map(parseIndexLine).filter(Boolean).filter(e => e.filename === candidate.filename).length, 1);
});

await test('index browser and search ignore entries beyond the byte limit', async () => {
  writeRules('{ "shared_dir": false }');
  const index = fs.readFileSync(getMemoryIndex(), 'utf8');
  const late = '- [Late Index](late-index.md) 2026-01-01 -- late_index_token\n';
  fs.writeFileSync(getMemoryIndex(), '# Memory Index\n\n' + 'x'.repeat(MAX_BYTES + 100) + '\n' + late, 'utf8');
  try {
    assert.ok(!readIndexEntries().some(e => e.filename === 'late-index.md'), 'browser index is bounded');
    assert.ok(!searchMemory('late_index_token').some(e => e.filename === 'late-index.md'), 'index search is bounded');
  } finally {
    fs.writeFileSync(getMemoryIndex(), index, 'utf8');
  }
});

// ═══════════════════════════════════════════════════════════
await test('missing index reads stay read-only', () => {
  writeRules('{ "shared_dir": false }');
  const index = getMemoryIndex();
  const before = fs.readFileSync(index);
  fs.unlinkSync(index);
  try {
    assert.ok(readMemoryIndex(300).includes('Memory Index'));
    assert.ok(!fs.existsSync(index), 'only locked mutation paths may create the index');
  } finally { fs.writeFileSync(index, before); }
});

await test('retired recap cleanup refuses a co-tenant lock', async () => {
  const index = path.join(SHARED_DIR_PATH, 'MEMORY.md');
  const before = fs.readFileSync(index);
  const fixture = '# Memory Index\n\n- [recap](last-session-recap.md) 2026-10-01 -- retired\n- [Keep](keep.md) -- keep\n';
  fs.writeFileSync(index, fixture);
  const lock = path.join(SHARED_DIR_PATH, '.lock');
  fs.writeFileSync(lock, `${process.pid}\t${Date.now()}\tco-tenant`);
  try {
    await retireRecapEntries();
    assert.equal(fs.readFileSync(index, 'utf8'), fixture);
  } finally { fs.unlinkSync(lock); fs.writeFileSync(index, before); }
});

await test('unindexed filename collisions preserve a different topic', async () => {
  writeRules('{ "shared_dir": false }');
  await executeWriteMemory({ topic: 'Owner+Audit', content: 'original', summary: 'original' });
  await executeRemoveMemory({ topic: 'Owner+Audit' });
  const file = path.join(getMemoryDir(), 'owneraudit.md');
  const before = fs.readFileSync(file, 'utf8');
  await executeWriteMemory({ topic: 'OwnerAudit', content: 'unrelated', summary: 'unrelated' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.ok(readIndex().includes('(owneraudit-2.md)'));
});

await test('local lock wait is bounded and never writes unlocked', async () => {
  writeRules('{ "shared_dir": false }');
  const lock = path.join(getMemoryDir(), '.lock');
  fs.writeFileSync(lock, `${process.pid}\t${Date.now()}\tlocal`);
  const releaseTimer = setTimeout(() => fs.rmSync(lock, { force: true }), 1000);
  try {
    const result = await executeWriteMemory({ topic: 'Local Busy Audit', content: 'bad', summary: 'bad' });
    assert.match(result, /busy/i);
    assert.ok(!readIndex().includes('(local-busy-audit.md)'));
  } finally { clearTimeout(releaseTimer); fs.rmSync(lock, { force: true }); }
});

await test('stale lock recheck preserves a replacement live holder', async () => {
  writeRules('{ "shared_dir": true }');
  getMemoryDir();
  const lock = path.join(SHARED_DIR_PATH, '.lock');
  fs.writeFileSync(lock, '999999\t0\tdead');
  const old = new Date(Date.now() - 20000);
  fs.utimesSync(lock, old, old);
  const kill = process.kill;
  const replacement = `${process.pid}\t${Date.now()}\treplacement`;
  process.kill = (pid, signal) => {
    if (pid === 999999) {
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, replacement);
      throw Object.assign(new Error('dead'), { code: 'ESRCH' });
    }
    return kill(pid, signal);
  };
  try {
    const result = await executeWriteMemory({ topic: 'Reclaimer Audit', content: 'bad', summary: 'bad' });
    assert.match(result, /busy/i);
    assert.equal(fs.readFileSync(lock, 'utf8'), replacement);
  } finally { process.kill = kill; fs.rmSync(lock, { force: true }); }
});

// ═══════════════════════════════════════════════════════════
await test('updated metadata is recoverable from the topic frontmatter', async () => {
  writeRules('{ "shared_dir": false }');
  await executeWriteMemory({ topic: 'Metadata Recovery Audit', content: 'old', summary: 'old' });
  await executeWriteMemory({ topic: 'Metadata Recovery Audit', content: 'new', summary: 'new summary', mode: 'replace' });
  const text = fs.readFileSync(path.join(getMemoryDir(), 'metadata-recovery-audit.md'), 'utf8');
  assert.ok(text.includes('description: "new summary"'));
  assert.ok(!text.includes('\nold\n'));
});

await test('index commit failures roll back a topic replacement', async () => {
  writeRules('{ "shared_dir": false }');
  await executeWriteMemory({ topic: 'Rollback Audit', content: 'original', summary: 'original' });
  const topic = path.join(getMemoryDir(), 'rollback-audit.md');
  const before = fs.readFileSync(topic, 'utf8');
  const indexBefore = readIndex();
  const index = getMemoryIndex();
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => { if (to === index) throw new Error('injected index failure'); return rename(from, to); };
  try { await assert.rejects(executeWriteMemory({ topic: 'Rollback Audit', content: 'replacement', summary: 'new', mode: 'replace' }), /index failure/); }
  finally { fs.renameSync = rename; }
  assert.equal(fs.readFileSync(topic, 'utf8'), before);
  assert.equal(readIndex(), indexBefore);
});

await test('bounded index reads refuse a symlink swapped after the candidate check', () => {
  writeRules('{ "shared_dir": false }');
  const index = getMemoryIndex();
  const before = fs.readFileSync(index);
  const outside = path.join(TMP, 'outside-index.md');
  fs.writeFileSync(outside, '- [PRIVATE_MARKER](private.md) -- private\n');
  const lstat = fs.lstatSync;
  let swapped = false;
  fs.lstatSync = (file, ...args) => {
    const stat = lstat(file, ...args);
    if (file === index && !swapped) {
      fs.unlinkSync(index);
      fs.symlinkSync(outside, index);
      swapped = true;
    }
    return stat;
  };
  try {
    assert.throws(() => readIndexEntries());
    assert.ok(!String(readMemoryIndex(300)).includes('PRIVATE_MARKER'));
  } finally { fs.lstatSync = lstat; fs.unlinkSync(index); fs.writeFileSync(index, before); }
});

// ═══════════════════════════════════════════════════════════
// Results
// ═══════════════════════════════════════════════════════════

await test('store and config FIFO reads are refused without blocking', async () => {
  if (process.platform === 'win32') return;
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(TMP, 'fifo-read-'));
  const script = `import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; const c = await import(${JSON.stringify(new URL('../extensions/memory-core.mjs', import.meta.url).href)}); const index = c.getMemoryIndex(); fs.mkdirSync(path.dirname(index), { recursive: true }); execFileSync('mkfifo', [index]); await assert.rejects(c.executeWriteMemory({ topic: 'FIFO Probe', content: 'body', summary: 'body' }), /regular/); fs.unlinkSync(c.MEMORY_RULES); execFileSync('mkfifo', [c.MEMORY_RULES]); assert.equal(c.parseRules().maxLines, 300);`;
  try {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, PI_CODING_AGENT_DIR: dir, PI_SHARED_MEMORY_HOME: dir }, timeout: 2000 });
    assert.equal(child.status, 0, child.error?.message || child.stderr.toString());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

await test('exclusive config publication preserves a racing creator', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(TMP, 'config-race-'));
  const script = `import assert from 'node:assert/strict'; import fs from 'node:fs'; const c = await import(${JSON.stringify(new URL('../extensions/memory-core.mjs', import.meta.url).href)}); const write = fs.writeFileSync; const link = fs.linkSync; let raced = false; const create = () => { if (!raced) { raced = true; write(c.MEMORY_RULES, '{ "max_lines": 234 }'); } }; fs.writeFileSync = (file, ...args) => { if (file === c.MEMORY_RULES) create(); return write(file, ...args); }; fs.linkSync = (from, to) => { if (to === c.MEMORY_RULES) create(); return link(from, to); }; assert.equal(c.parseRules().maxLines, 234); assert.equal(JSON.parse(fs.readFileSync(c.MEMORY_RULES, 'utf8')).max_lines, 234);`;
  try {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, PI_CODING_AGENT_DIR: dir, PI_SHARED_MEMORY_HOME: dir }, timeout: 2000 });
    assert.equal(child.status, 0, child.error?.message || child.stderr.toString());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});



await test('blank mutation queries cannot target a sole topic', async () => {
  writeRules('{}');
  const index = getMemoryIndex();
  fs.mkdirSync(path.dirname(index), { recursive: true });
  fs.writeFileSync(index, '');
  await executeWriteMemory({topic:'Audit Sole', content:'body', summary:'summary'});
  const before = readIndex();
  for (const topic of ['', '   ']) {
    assert.match(await executeRemoveMemory({topic}), /invalid topic/i);
    assert.match(await executePinMemory({topic, pin:true}), /invalid topic/i);
  }
  assert.equal(readIndex(), before);
});
await test('summary pin markers are data and stale pins heal', async () => {
  await executeWriteMemory({topic:'Audit Flags', content:'body', summary:'literal [pin] marker'});
  assert.equal(readIndexEntries().find(e => e.name === 'Audit Flags').pinned, false);
  await executePinMemory({topic:'Audit Flags', pin:true});
  await executePinMemory({topic:'Audit Flags', pin:false});
  assert.equal(readIndexEntries().find(e => e.name === 'Audit Flags').summary, 'literal [pin] marker');
  const stale = maintainIndex(['- [Audit Flags](audit-flags.md) [pin] 2000-01-01 [stale?] -- literal [pin] marker'], parseRules());
  assert.ok(!stale[0].includes('[stale?]'));
  assert.match(await executeRemoveMemory({topic:'Audit Flags'}), /^Removed/);
});
await test('search excludes removed and unindexed topics', async () => {
  await executeWriteMemory({topic:'Audit Search', content:'AUDIT_SEARCH_MARKER', summary:'ordinary'});
  assert.equal(searchMemory('AUDIT_SEARCH_MARKER').length, 1);
  await executeRemoveMemory({topic:'Audit Search'});
  assert.equal(searchMemory('AUDIT_SEARCH_MARKER').length, 0);
});
await test('numbered carry-over collisions reuse identical destinations', async () => {
  writeRules('{}');
  const local = getMemoryDir();
  const shared = path.join(SHARED_HOME, '.agents', 'memory');
  fs.mkdirSync(shared, {recursive:true});
  fs.writeFileSync(path.join(local, 'MEMORY.md'), '- [Audit Retry](audit-retry.md) 2026-01-01 -- retry\n');
  fs.writeFileSync(path.join(local, 'audit-retry.md'), 'local retry');
  fs.writeFileSync(path.join(shared, 'audit-retry.md'), 'foreign');
  fs.writeFileSync(path.join(shared, 'audit-retry-opim.md'), 'foreign suffix');
  writeRules('{"shared_dir":true}');
  _resetCarryOver(); getMemoryDir();
  _resetCarryOver(); getMemoryDir();
  assert.ok(!fs.existsSync(path.join(shared, 'audit-retry-opim-3.md')));
  writeRules('{}');
});

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
