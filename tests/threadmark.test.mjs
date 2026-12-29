import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { currentContext, runAction } from '../src/threadmark.mjs';
import { placeholderFromPreview } from '../src/app-server.mjs';
import { tag } from '../src/startup.mjs';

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
const name = '整理示例清单';

function mock(t, initial = name) {
  const dir = mkdtempSync(join(tmpdir(), 'tm-unit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const now = Date.now();
  const start = tag(id, cwd, now);
  const thread = {
    id, sessionId: id, cwd, ephemeral: false, source: 'vscode', originator: context.origin,
    path: join(env.CODEX_HOME, 'sessions', 'test.jsonl'), name: initial, turns: [],
    preview: 'not for storage', createdAt: Math.floor(now / 1000), parentThreadId: null, forkedFromId: null,
  };
  const writes = [];
  const api = {
    readThread: async token => {
      assert.equal(token, id);
      const { preview, ...metadata } = thread;
      return { ...metadata, placeholder: placeholderFromPreview(preview) };
    },
    setName: async (token, value) => { assert.equal(token, id); writes.push(value); thread.name = value; }
  };
  const run = (command, params) => runAction(api, context, dir, { command, ...params });
  const apply = () => run('apply', { title, expect: name });
  const auto = params => run('auto', { title, start, ...params });
  return { thread, api, writes, run, apply, auto, file: join(dir, id + '.json'), lock: join(dir, id + '.lock') };
}

test('sidebar checks bind both names to the current root without changing storage', async t => {
  const { thread, run, apply, writes } = mock(t);
  const calls = [];
  const desktop = async request => {
    calls.push(request);
    return request.sync ? 'visible' : 'stale';
  };
  const check = (sync = false) => run('sidebar', { desktop, sync });
  assert.equal((await check(true)).status, 'protected');
  assert.equal(calls.length, 0);
  await apply();
  assert.deepEqual(await check(), { status: 'stale' });
  assert.deepEqual(await check(true), { status: 'visible' });
  assert.deepEqual(calls, [false, true].map(sync => ({ previous: name, saved: title, sync })));
  thread.name = 'Atlas | 独立改名';
  assert.equal((await check(true)).status, 'protected');
  assert.equal(calls.length, 2);
  assert.deepEqual(writes, [title]);
});

test('sidebar handles an exact preview without a journal and rejects a concurrent rename', async t => {
  const { thread, run, writes } = mock(t, title);
  thread.preview = '选购展示架有什么要点？';
  const result = await run('sidebar', { sync: true, desktop: async request => {
    assert.deepEqual(request, { previous: thread.preview, saved: title, sync: true });
    thread.name = 'Atlas | 新标题';
    return 'visible';
  } });
  assert.deepEqual(result, { status: 'protected', reason: 'name_changed' });
  assert.deepEqual(writes, []);
});

test('unverifiable or missing previews cannot authorize desktop writes', async t => {
  const { thread, run, auto } = mock(t);
  thread.preview = name;
  assert.equal((await auto()).status, 'renamed');
  thread.preview = 'different';
  const result = await run('sidebar', { sync: true, desktop: async () => assert.fail('no desktop access') });
  assert.equal(result.status, 'protected');
});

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

test('auto accepts empty names and only the exact short or 59 + ellipsis placeholder', async t => {
  for (const initial of [null, '']) {
    const { auto, run } = mock(t, initial);
    assert.equal((await auto()).status, 'renamed');
    assert.equal((await run('restore')).status, 'no_original_name');
  }
  const prefix = '保'.repeat(59);
  for (const [preview, initial] of [
    ['私密占位文本', '私密占位文本'], [prefix + '密', prefix + '密'], [prefix + '密文', prefix + '…'],
    ['  两行\n测试  ', '两行 测试']
  ]) {
    const { auto, run, thread, writes, file } = mock(t, initial);
    thread.preview = preview;
    assert.equal((await run('apply', { title })).status, 'protected');
    assert.deepEqual(await auto(), { status: 'renamed', name: title });
    const record = JSON.parse(readFileSync(file));
    assert.match(record.placeholderHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(record, { version: 2, id, title, placeholderHash: record.placeholderHash });
    assert.equal((await run('status')).canRestore, true);
    assert.equal((await auto({ title: 'Demo | 新题目' })).status, 'protected');
    assert.deepEqual(await run('restore'), { status: 'restored', name: null });
    assert.equal((await run('restore')).status, 'already_original');
    assert.equal((await auto()).status, 'protected');
    assert.deepEqual(writes, [title, initial]);
    assert(!readFileSync(file + '.restored', 'utf8').includes(initial));
  }
});

test('auto protects custom, structured, near-match, missing and ambiguous names', async t => {
  const prefix = '甲'.repeat(59);
  const { thread, writes, auto, file } = mock(t);
  for (const [preview, current] of [
    ['任务', '任务 '], ['两行\n测试', '两行测试'], ['ABC', 'abc'], ['任务', '人工设置'], [undefined, '任务'],
    ['X | Y', 'X | Y'], ['X｜Y', 'X｜Y'], [prefix + '乙', prefix + '…'],
    [prefix + '乙丙', prefix + '...'], [prefix + '乙丙', prefix + '乙丙'],
    [prefix + '乙丙', prefix + '乙'], [prefix + '乙丙', prefix.slice(1) + '…']
  ]) {
    Object.assign(thread, { preview, name: current });
    assert.deepEqual(await auto(), { status: 'protected', reason: 'existing_name' });
  }
  assert(!existsSync(file));
  assert.deepEqual(writes, []);
});

test('auto replaces only a verbatim linked preview and restores from a fingerprint', async t => {
  const label = 'Atlas | 示例清单';
  const ref = '[' + label + '](codex://threads/12345678-0000-7000-8000-111111111111)';
  const placeholder = label + ' 设计编号';
  const { thread, writes, auto, run, file } = mock(t, label);
  thread.preview = ref + '\n设计编号';
  for (const other of [label, placeholder + ' ', label + ' 设计编码', ref + ' 设计编号']) {
    thread.name = other;
    assert.equal((await auto()).status, 'protected');
  }
  assert.deepEqual(writes, []);
  thread.name = placeholder;
  assert.equal((await auto()).status, 'renamed');
  assert.equal(JSON.parse(readFileSync(file)).version, 2);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /设计编号|示例清单|codex:\/\//);
  thread.preview = ref + '\n其他请求';
  assert.equal((await run('restore')).status, 'protected');
  thread.preview = ref + '\n设计编号';
  assert.equal((await run('restore')).status, 'restored');
  assert.deepEqual(writes, [title, placeholder]);
});

test('startup and root protections still apply to an exact placeholder', async t => {
  const { thread, auto, writes } = mock(t);
  thread.preview = name;
  assert.equal((await auto({ expect: name })).reason, 'not_new_root');
  assert.equal((await auto({ start: tag(id, cwd, Date.now() - 3600001) })).reason, 'not_new_root');
  thread.forkedFromId = 'parent';
  await assert.rejects(auto(), { code: 'THREAD_MISMATCH' });
  assert.deepEqual(writes, []);
});

test('auto restoration requires an exact reconstruction and never overrides a manual edit', async t => {
  const { thread, auto, writes, run } = mock(t);
  thread.preview = name;
  await auto();
  for (const preview of [undefined, '另一句']) {
    thread.preview = preview;
    assert.equal((await run('status')).canRestore, false);
    assert.deepEqual(await run('restore'), { status: 'protected', reason: 'placeholder_unavailable' });
  }
  thread.preview = name;
  thread.name = '用户自定义';
  assert.equal((await run('restore')).reason, 'external_change');
  assert.equal((await auto()).reason, 'external_change');
  assert.deepEqual(writes, [title]);
});

test('revalidates preview and name under lock before automatic rename and restore', async t => {
  for (const restoring of [false, true]) {
    for (const changed of ['name', 'preview']) {
      const { thread, api, auto, run, writes, file } = mock(t);
      thread.preview = name;
      if (restoring) await auto();
      const read = api.readThread;
      let n = 0;
      api.readThread = token => {
        if (++n === 3) thread[changed] = '用户更改';
        return read(token);
      };
      const result = restoring ? await run('restore') : await auto();
      assert.equal(result.status, 'protected');
      assert.equal(result.reason, changed === 'name' ? 'name_changed' : 'placeholder_unavailable');
      assert.deepEqual(writes, restoring ? [title] : []);
      assert(!existsSync(file + '.pending'));
    }
  }
});
