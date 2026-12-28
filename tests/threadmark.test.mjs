import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { currentContext, runAction } from '../src/threadmark.mjs';

const id = '12345678-0000-7000-8000-123456789abc';
const cwd = join(tmpdir(), 'Test project');
const env = {
  CODEX_HOME: join(tmpdir(), 'demo-home'),
  CODEX_THREAD_ID: id, CODEX_SESSION_ID: id,
  CODEX_APP_RUNTIME_CLI_PATH: join(tmpdir(), 'codex.exe'),
  CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'Codex Desktop'
};
const context = currentContext(env, cwd);
const title = 'Codex | 会话自动命名';
const name = '分析一下';

function mock(t, initial = name) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const thread = {
    id, sessionId: id, cwd, ephemeral: false, source: 'vscode', originator: context.origin,
    path: join(env.CODEX_HOME, 'sessions', 'test.jsonl'), name: initial, turns: [],
    preview: 'not for storage', parentThreadId: null, forkedFromId: null,
  };
  const writes = [];
  const api = {
    readThread: async token => { assert.equal(token, id); return { ...thread }; },
    setName: async (token, value) => { assert.equal(token, id); writes.push(value); thread.name = value; }
  };
  const run = (command, params) => runAction(api, context, dir, { command, ...params });
  const apply = () => run('apply', { title, expect: name });
  return { thread, api, writes, run, apply, file: join(dir, id + '.json'), lock: join(dir, id + '.lock') };
}

test('identifies the calling root only, without guessing from recent history', () => {
  assert.equal(context.id, id);
  for (const patch of [
    { CODEX_THREAD_ID: '' }, { CODEX_SESSION_ID: 'other' }, { CODEX_SESSION_ID: undefined },
    { CODEX_THREAD_ID: '../id', CODEX_SESSION_ID: '../id' },
    { CODEX_APP_RUNTIME_CLI_PATH: 'codex.exe' }, { CODEX_APP_RUNTIME_CLI_PATH: join(tmpdir(), 'other.exe') },
  ]) assert.throws(() => currentContext({ ...env, ...patch }, cwd));
});

test('only accepts a persistent, matching, local root with an explicitly returned name', async t => {
  const { thread, writes, apply } = mock(t);
  for (const change of [
    { id: 'x' }, { sessionId: 'x' }, { parentThreadId: 'x' }, { forkedFromId: 'x' },
    { source: { subAgent: 'helper' } }, { source: 'exec' }, { cwd: join(cwd, 'other') },
    { originator: 'other' }, { ephemeral: true }, { path: null },
    { path: join(context.home, 'archived_sessions', 'x') }, { name: undefined }, { turns: [{}] }
  ]) {
    const original = { ...thread };
    Object.assign(thread, change);
    await assert.rejects(apply(), { code: 'THREAD_MISMATCH' });
    Object.assign(thread, original);
  }
  assert.equal(writes.length, 0);
});

test('preserves a preexisting title and requires the exact previous value', async t => {
  const { run, file, writes } = mock(t);
  assert.equal((await run('apply', { title })).status, 'protected');
  assert.equal((await run('apply', { title, expect: 'other' })).status, 'protected');
  assert.equal((await run('apply', { title: name })).status, 'unchanged');
  assert.equal(writes.length, 0);
  assert(!existsSync(file));
});

test('names once, keeps only a minimal journal, verifies, and restores exactly once', async t => {
  const { run, apply, file, writes } = mock(t);
  assert.equal((await apply()).status, 'renamed');
  assert.equal((await run('status')).canRestore, true);
  assert.deepEqual(JSON.parse(readFileSync(file)), { id, version: 1, before: name, title });
  assert.equal((await apply()).status, 'unchanged');
  assert.equal((await run('apply', { title: 'X | Y', expect: title })).status, 'protected');
  assert.equal((await run('restore')).status, 'restored');
  assert.equal((await run('restore')).status, 'already_original');
  assert.equal((await apply()).status, 'protected');
  assert.deepEqual(writes, [title, name]);
});

test('a null title can be named but cannot be set back to empty by the public API', async t => {
  const { run, writes } = mock(t, null);
  assert.equal((await run('apply', { title })).status, 'renamed');
  assert.equal((await run('restore')).status, 'no_original_name');
  assert.deepEqual(writes, [title]);
});

test('does not overwrite a later manual edit, even with expect or restore', async t => {
  const { run, apply, thread, writes } = mock(t);
  await apply();
  thread.name = '人工设置';
  assert.equal((await run('status')).status, 'external_change');
  assert.equal((await run('apply', { title, expect: thread.name })).status, 'protected');
  assert.equal((await run('restore')).status, 'protected');
  assert.deepEqual(writes, [title]);
});

test('rechecks the title immediately before writing', async t => {
  const { api, apply, writes, thread, run } = mock(t);
  let reads = 0;
  api.readThread = async () => ({ ...thread, name: ++reads < 3 ? name : title });
  assert.equal((await apply()).status, 'protected');
  assert.equal((await run('restore')).status, 'no_record');
  assert.deepEqual(writes, []);
});

test('a second writer cannot race the first one', async t => {
  const { lock, apply, writes } = mock(t);
  writeFileSync(lock, 'busy');
  await assert.rejects(apply(), { code: 'BUSY' });
  assert.deepEqual(writes, []);
});

test('a lost reply never causes a retry or an unverified restore', async t => {
  const { api, run, apply, writes } = mock(t);
  const set = api.setName;
  api.setName = async (...a) => { await set(...a); throw new Error('disconnected'); };
  await assert.rejects(apply(), { code: 'UNVERIFIED' });
  assert.equal((await run('status')).status, 'uncertain');
  api.setName = set;
  assert.equal((await run('restore')).status, 'protected');
  assert.deepEqual(writes, [title]);
});

test('invalid recovery data is never trusted', async t => {
  const { apply, file, writes } = mock(t);
  writeFileSync(file, JSON.stringify({ id: 'wrong', before: name, title, version: 1 }));
  await assert.rejects(apply(), { code: 'BAD_RECORD' });
  assert.deepEqual(writes, []);
});
