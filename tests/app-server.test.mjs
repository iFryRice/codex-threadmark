import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { placeholderFromPreview, withAppServer } from '../src/app-server.mjs';

test('projects only the preview using desktop whitespace and UTF-16 truncation rules', () => {
  const prefix = '🧭'.repeat(29);
  assert.equal(placeholderFromPreview('  初始\n  标题  '), '初始 标题');
  assert.equal(placeholderFromPreview(prefix + '一二'), prefix + '一二');
  assert.equal(placeholderFromPreview(prefix + '🧭二'), prefix + '…');
  assert.equal(placeholderFromPreview(prefix + ' 一二'), prefix + '…');
  assert.equal(placeholderFromPreview(prefix + '一二三'), prefix + '一…');
  assert.equal(placeholderFromPreview('a'.repeat(500)), 'a'.repeat(59) + '…');
  for (const unsafe of [null, {}, 3, '', '   ', 'Atlas | 示例', '题签｜示例', '第一行\0第二行', '\ud800']) {
    assert.equal(placeholderFromPreview(unsafe), null);
  }
});

// Use Node as an isolated JSONL peer. No test starts a real Codex process.
const peer = String.raw`
  const { createInterface } = require('node:readline');
  const mode = process.argv[1];
  const lines = createInterface({input: process.stdin});
  const send = data => console.log(JSON.stringify(data));
  let ready = false;
  let name = 'old';
  let writes = 0;
  lines.on('line', line => {
    const {id, method, params} = JSON.parse(line);
    if (mode === 'unresponsive') return;
    if (method === 'initialize') {
      if (!params.clientInfo.name || !params.clientInfo.version) process.exit(10);
      send({id, result: {userAgent: 'mock'}});
    } else if (method === 'initialized') {
      if (id !== undefined) process.exit(11);
      ready = true;
    } else if (!ready) {
      process.exit(12);
    } else if (mode === 'rejected') {
      console.error('PRIVATE_STDERR');
      send({id, error: {code: -32000, message: 'PRIVATE_RPC'}});
    } else if (mode === 'malformed') {
      console.log('{PRIVATE_JSON');
    } else if (mode === 'closed') {
      console.error('PRIVATE_CRASH');
      process.exit(13);
    } else if (method === 'thread/read') {
      if (params.includeTurns !== false || params.threadId !== 'root') process.exit(14);
      send({id: 10000, result: {ignored: true}});
      const turns = mode === 'history' ? ['PRIVATE_TEXT'] : [];
      send({id, result: {thread: {id: params.threadId, preview: 'PRIVATE_PREVIEW', name, turns, writes}}});
    } else if (method === 'thread/name/set') {
      if (params.threadId !== 'root' || ++writes > 1) process.exit(15);
      name = params.name;
      send({method: 'thread/name/updated', params: {threadId: params.threadId}});
      if (mode !== 'lost-reply') send({id, result: {}});
    } else {
      process.exit(16);
    }
  });
`;

function mock(mode, timeoutMs = 5000) {
  const run = { closed: false, options: { timeoutMs } };
  run.options.spawnProcess = (exe, args, options) => {
    run.start = { exe, args, options };
    const proc = spawn(process.execPath, ['-e', peer, mode], options);
    proc.once('close', () => { run.closed = true; });
    return proc;
  };
  return run;
}

test('uses JSONL handshake, metadata-only reads, notifications and a single write', async () => {
  const fixture = mock('ok');
  const title = 'Codex | 会话自动命名';
  const value = await withAppServer(process.execPath, async ({ readThread, setName }) => {
    const before = await readThread('root');
    assert.deepEqual(before, { id: 'root', name: 'old', turns: [], writes: 0 });
    assert.equal(before.placeholder, 'PRIVATE_PREVIEW');
    assert.equal(before.preview, undefined);
    assert.doesNotMatch(JSON.stringify(before), /PRIVATE/);
    await setName('root', title);
    return readThread('root');
  }, fixture.options);
  assert.deepEqual(value, { id: 'root', name: title, turns: [], writes: 1 });
  assert.equal(fixture.closed, true);
  assert.deepEqual(fixture.start, {
    exe: process.execPath, args: ['app-server', '--stdio'],
    options: { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] },
  });
});

for (const [mode, expected] of [
  ['rejected', 'RPC'], ['malformed', 'PROTOCOL'], ['history', 'PROTOCOL'],
  ['closed', 'CLOSED'], ['unresponsive', 'TIMEOUT'], ['lost-reply', 'TIMEOUT'],
]) {
  test('bounds lifetime and sanitizes errors for ' + mode, { timeout: 9000 }, async () => {
    const fixture = mock(mode, expected === 'TIMEOUT' ? 900 : 5000);
    const request = withAppServer(process.execPath, async api => {
      if (mode === 'lost-reply') return api.setName('root', 'PRIVATE_TITLE');
      return api.readThread('root');
    }, fixture.options);
    await assert.rejects(request, error => {
      assert.equal(error.code, 'APP_SERVER_' + expected);
      assert.doesNotMatch(error.stack, /PRIVATE/);
      if (mode === 'lost-reply') assert.match(error.message, /thread\/name\/set/);
      return true;
    });
    assert.equal(fixture.closed, true);
  });
}

test('closes the server and propagates callback exceptions', async () => {
  const fixture = mock('ok');
  const original = new Error('application check');
  await assert.rejects(withAppServer(process.execPath, () => {
    throw original;
  }, fixture.options), error => error === original);
  assert.equal(fixture.closed, true);
});

test('rejects unsafe launch options and sanitizes startup errors', async () => {
  const opts = { spawnProcess() { throw new Error('PRIVATE_PATH'); } };
  await assert.rejects(withAppServer('codex.exe', () => {}, opts), { code: 'APP_SERVER_ARGUMENT' });
  await assert.rejects(withAppServer(process.execPath, () => {}, { ...opts, timeoutMs: 0 }),
    { code: 'APP_SERVER_ARGUMENT' });
  await assert.rejects(withAppServer(process.execPath, () => {}, opts), error => {
    assert.equal(error.code, 'APP_SERVER_SPAWN');
    assert.doesNotMatch(error.stack, /PRIVATE/);
    return true;
  });
});
