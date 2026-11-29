/* Unit tests for the shared atomic JSON/file store helper. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from '../../server/lib/json-store.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-json-store-'));

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('readJsonFile returns fallback for missing or corrupt files', () => {
  const missing = path.join(tmpDir, 'nope.json');
  assert.deepEqual(readJsonFile(missing, { items: [] }), { items: [] });

  const corrupt = path.join(tmpDir, 'bad.json');
  fs.writeFileSync(corrupt, '{not-json', 'utf8');
  assert.deepEqual(readJsonFile(corrupt, () => ({ ok: false })), { ok: false });
});

test('writeJsonAtomic creates parent dirs, writes atomically, and leaves no temp files', () => {
  const file = path.join(tmpDir, 'nested', 'state.json');
  writeJsonAtomic(file, { version: 1, values: ['a', 'b'] });
  assert.deepEqual(readJsonFile(file, null), { version: 1, values: ['a', 'b'] });

  writeJsonAtomic(file, { version: 2, values: ['c'] });
  assert.deepEqual(readJsonFile(file, null), { version: 2, values: ['c'] });

  const entries = fs.readdirSync(path.dirname(file));
  assert.deepEqual(entries, ['state.json']);
});

test('writeTextAtomic writes plain UTF-8 text cleanly', () => {
  const file = path.join(tmpDir, 'lines.jsonl');
  writeTextAtomic(file, '{"a":1}\n{"b":2}\n');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}\n{"b":2}\n');
});
