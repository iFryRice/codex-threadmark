// Only temporary local profiles. The mock Responses endpoint never contacts a provider.
import { createServer } from 'node:http';
import { once } from 'node:events';

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  basename, dirname, isAbsolute, join, relative, sep, toNamespacedPath,
} from 'node:path';
import { createInterface } from 'node:readline';
import pkg from '../package.json' with { type: 'json' };

const linkedTask = '沿用这个项目，按展厅整理清点表。' +
  '每个展品一行，列出编号、展柜位置与说明文字。请补充一行虚构示例，方便测试导出和打印。';
const samples = {
  category: '怎样选择无线鼠标和有线鼠标？',
  preview: 'This is a long first message to exercise the local Codex sidebar preview in Threadmark.',
  declared: '为 Orchid 项目设计一套展品编号规则，区分展厅与展柜。',
  linked: '[Orchid | 项目清单](codex://threads/12345678-0000-7000-8000-123456789abc)\n' +
    linkedTask,
};
const placeholders = {
  category: samples.category,
  preview: samples.preview.slice(0, 59) + '…',
  declared: samples.declared,
  linked: ('Orchid | 项目清单 ' + linkedTask).slice(0, 59) + '…',
};
function mockProvider() {
  return createServer((req, res) => {
    req.resume();
    const data = { id: 'resp_test', object: 'response', model: 'test', output: [],
      usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const status of ['created', 'completed']) {
      const type = 'response.' + status;
      const response = { ...data, status: status === 'created' ? 'in_progress' : status };
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, response }) + '\n\n');
    }
    res.end();
  });
}

const origin = 'codex_threadmark_test';
const initial = '示例对话';
const desired = 'Codex | 会话自动命名';
const config = port => `model_provider = "test"
model = "test"
[model_providers.test]
name = "test"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
[features]
hooks = false
[analytics]
enabled = false
`;

function environment(home) {
  const env = {};
  for (const key of [
    'SystemRoot', 'ComSpec', 'PATH', 'PATHEXT', 'windir', 'OS',
    'PROCESSOR_ARCHITECTURE', 'SYSTEMDRIVE', 'ProgramFiles', 'ProgramData',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  for (const key of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA']) {
    env[key] = home;
  }
  env.HTTP_PROXY = env.HTTPS_PROXY = 'http://127.0.0.1:1';
  env.NO_PROXY = '127.0.0.1,localhost';
  return env;
}

function copyTool(home) {
  const source = dirname(import.meta.dirname);
  const target = join(home, 'tool');
  mkdirSync(join(target, 'src'), { recursive: true });
  for (const file of ['rename.mjs', 'package.json', 'settings.json', 'projects.json', 'auto-start.mjs', 'auto-write.mjs']) {
    assert(lstatSync(join(source, file)).isFile());
    copyFileSync(join(source, file), join(target, file));
  }
  for (const file of readdirSync(join(source, 'src'), { withFileTypes: true })) {
    assert(file.isFile(), 'Unexpected non-file in src');
    copyFileSync(join(source, 'src', file.name), join(target, 'src', file.name));
  }
  return join(target, 'rename.mjs');
}

async function seedThread(cli, cwd, env, kind = 'named') {
  const proc = spawn(cli, ['app-server', '--stdio'], {
    cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = new Promise(resolve => proc.once('close', resolve));
  proc.on('error', () => proc.stdout.destroy());
  proc.stdin.on('error', () => proc.stdout.destroy());
  const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const responses = lines[Symbol.asyncIterator]();
  const watchdog = setTimeout(() => proc.kill('SIGKILL'), 45000);
  let serial = 0;
  const send = msg => proc.stdin.write(JSON.stringify(msg) + '\n');
  async function request(method, params) {
    const id = ++serial;
    send({ id, method, params });
    while (true) {
      const { done, value } = await responses.next();
      assert(!done, 'App Server disconnected during ' + method);
      const msg = JSON.parse(value);
      if (msg.method || msg.id !== id) continue;
      assert(!msg.error && Object.hasOwn(msg, 'result'), 'RPC failed: ' + method);
      return msg.result;
    }
  }
  try {
    await request('initialize', { clientInfo: { name: origin, version: pkg.version },
      capabilities: { experimentalApi: true } });
    send({ method: 'initialized', params: {} });
    const { thread } = await request('thread/start', {
      cwd, ephemeral: false, model: 'test', modelProvider: 'test',
    });
    assert(thread.id && thread.sessionId === thread.id && !thread.parentThreadId &&
      !thread.forkedFromId && thread.ephemeral === false, 'Expected a fresh persistent root');
    assert.equal(relative(toNamespacedPath(cwd), toNamespacedPath(thread.cwd)), '');
    assert(thread.path && isAbsolute(thread.path));
    const local = relative(toNamespacedPath(env.CODEX_HOME), toNamespacedPath(thread.path));
    assert(local && !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep),
      'Thread storage escaped the test profile');
    if (samples[kind]) {
      const prompt = samples[kind];
      await request('turn/start', { threadId: thread.id, model: 'test',
        input: [{ type: 'text', text: prompt, text_elements: [] }] });
      while (true) {
        const { value: line, done } = await responses.next();
        assert(!done);
        const update = JSON.parse(line);
        if (update.method !== 'turn/completed') continue;
        assert.equal(update.params.turn.status, 'completed');
        break;
      }
      await request('thread/name/set', { threadId: thread.id, name: placeholders[kind] });
      const { thread: marked } = await request('thread/read', { threadId: thread.id, includeTurns: false });
      assert.equal(marked.preview, prompt);
    } else if (kind === 'named') {
      await request('thread/name/set', { threadId: thread.id, name: initial });
    } else {
      // Persist the otherwise empty fixture without starting a billable model turn.
      await request('thread/inject_items', { threadId: thread.id, items: [{
        type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Example task' }]
      }] });
    }
    return thread.id;
  } finally {
    proc.stdin.end();
    const shutdown = setTimeout(() => proc.kill('SIGKILL'), 5000);
    await closed;
    clearTimeout(shutdown);
    clearTimeout(watchdog);
    lines.close();
  }
}

async function main() {
  const cli = process.argv[2] || process.env.CODEX_APP_RUNTIME_CLI_PATH;
  assert(cli && isAbsolute(cli) && basename(cli).toLowerCase() === 'codex.exe' &&
    lstatSync(cli).isFile(), 'Provide an absolute path to codex.exe');
  const parent = realpathSync(tmpdir());
  const prefix = 'codex-threadmark-it-';
  const home = mkdtempSync(join(parent, prefix));
  const created = lstatSync(home, { bigint: true });
  const server = mockProvider();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const cwd = join(home, 'demo');
    mkdirSync(cwd);
    writeFileSync(join(home, 'config.toml'), config(server.address().port), { flag: 'wx' });
    const tool = copyTool(home);
    // Substitute only the interactive UI in the isolated copy. Test the real
    // CLI, App Server readback, PowerShell stdin decoding and opt-in flag.
    const encode = text => Buffer.from(text).toString('base64');
    writeFileSync(join(dirname(tool), 'src', 'sidebar.ps1'), [
      '$ErrorActionPreference = "Stop"',
      '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
      '$data = [Console]::In.ReadToEnd() | ConvertFrom-Json',
      'function Encode-Label($value) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value)) }',
      `if ((Encode-Label $data.previous) -cne '${encode(initial)}') { exit 1 }`,
      `if ((Encode-Label $data.saved) -cne '${encode(desired)}') { exit 1 }`,
      'if ($data.sync -isnot [bool]) { exit 1 }',
      'if ($data.sync) { "visible" } else { "stale" }'
    ].join('\n'));
    const env = environment(home);
    const threadId = await seedThread(cli, cwd, env);
    const testEnv = {
      ...env, CODEX_THREAD_ID: threadId, CODEX_SESSION_ID: threadId,
      CODEX_APP_RUNTIME_CLI_PATH: cli, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: origin,
    };
    let input;
    function run(...args) {
      const result = spawnSync(process.execPath, [tool, ...args], {
        cwd, env: testEnv, shell: false, windowsHide: true, timeout: 60000,
        killSignal: 'SIGKILL', encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'],
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, 'Isolated CLI command failed: ' + args[0] + ' ' + result.stderr.slice(0, 250));
      return JSON.parse(result.stdout);
    }
    const apply = ['apply', '--project', 'Codex', '--topic', '会话自动命名'];
    assert.equal(run('status').name, initial);
    assert.equal(run(...apply).status, 'protected');
    assert.equal(run(...apply, '--expect', initial).status, 'renamed');
    assert.equal(run('status').name, desired);
    assert.deepEqual(run('sidebar'), { status: 'stale' });
    assert.deepEqual(run('sidebar', '--sync'), { status: 'visible' });
    assert.equal(run('status').name, desired);
    assert.equal(run('restore').status, 'restored');
    assert.equal(run('status').name, initial);
    // Use the actual CLI, both hook entries and the local RPC service.
    // Simulate only the model response and the Codex event envelopes.
    const cases = {
      empty: [{ project: '', category: '软件', topic: '会话自动命名' }, desired],
      category: [{ project: '', category: '硬件', topic: '鼠标选购' }, '硬件 | 鼠标选购'],
      preview: [{ project: 'Guessed project', topic: '会话自动命名' }, desired],
      declared: [{ project: 'Orchid', topic: '展品编号规则' }, 'Orchid | 展品编号规则'],
      linked: [{ project: 'Orchid', topic: '展厅清点表' }, 'Orchid | 展厅清点表'],
    };
    for (const [kind, [candidate, expected]] of Object.entries(cases)) {
      const paths = ['linked', 'category'].includes(kind) ? {} : { [cwd]: 'Codex' };
      writeFileSync(join(dirname(tool), 'projects.local.json'), JSON.stringify({ paths }));
      const fresh = await seedThread(cli, cwd, env, kind);
      const before = placeholders[kind] ?? null;
      testEnv.CODEX_SESSION_ID = testEnv.CODEX_THREAD_ID = fresh;
      const event = { hook_event_name: 'SessionStart', source: 'startup', session_id: fresh, cwd };
      const hook = spawnSync(process.execPath, [join(dirname(tool), 'auto-start.mjs')], {
        cwd, env: testEnv, encoding: 'utf8', input: JSON.stringify(event), windowsHide: true, timeout: 5000,
      });
      assert.equal(hook.status, 0);
      const instruction = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext;
      const token = instruction.match(/--start '([\d.a-f]+)' --stdin/)[1];
      input = JSON.stringify(candidate);
      function propose() {
        // The sandbox side must work even without a usable App Server or profile.
        const child = spawnSync(process.execPath, [tool, 'auto', '--start', token, '--stdin'], {
          cwd, env: { ...testEnv, CODEX_APP_RUNTIME_CLI_PATH: '', CODEX_HOME: 'inaccessible' },
          input, encoding: 'utf8', timeout: 5000, windowsHide: true,
        });
        assert.equal(child.status, 0);
        assert.equal(JSON.parse(child.stdout).status, 'proposed');
        const command = instruction.split('\n').find(line => line.includes(' | node '))
          .replace('{"project":"项目简称","category":"主题分类","topic":"任务主题"}', input);
        return { hook_event_name: 'PostToolUse', session_id: fresh, cwd, tool_name: 'Bash',
          tool_input: { command }, tool_response: child.stdout };
      }
      function deliver(payload) {
        // The hook only needs its registered binary and the trusted host event.
        const result = spawnSync(process.execPath, [join(dirname(tool), 'auto-write.mjs'), cli], {
          cwd, env, encoding: 'utf8', input: JSON.stringify(payload), windowsHide: true, timeout: 25000,
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), {});
      }
      if (kind === 'declared') {
        const correct = input;
        input = JSON.stringify({ project: 'Codex', topic: '展品编号规则' });
        deliver(propose());
        assert.equal(run('status').name, before);
        input = correct;
      }
      const first = propose();
      assert.equal(run('status').name, before);
      deliver({ ...first, session_id: threadId });
      assert.equal(run('status').name, before);
      deliver(first);
      const receipt = ['receipt', '--start', token];
      const runtime = testEnv.CODEX_APP_RUNTIME_CLI_PATH;
      testEnv.CODEX_APP_RUNTIME_CLI_PATH = '';
      assert.deepEqual(run(...receipt), { status: 'saved' });
      testEnv.CODEX_APP_RUNTIME_CLI_PATH = runtime;
      assert.equal(run('status').name, expected);
      input = JSON.stringify({ project: 'Atlas', topic: '其他任务' });
      deliver(propose());
      assert.equal(run('status').name, expected);
      if (before) {
        assert.equal(run('restore').status, 'restored');
        assert.equal(run('status').name, before);
      }
      testEnv.CODEX_SESSION_ID = testEnv.CODEX_THREAD_ID = threadId;
      assert.equal(run(...receipt).reason, 'not_new_root');
      assert.equal(run('auto', '--start', token, '--stdin').reason, 'not_new_root');
    }
    assert.equal(run('status').name, initial);
  } finally {
    server.close();
    server.closeAllConnections();
    // Only remove this run's freshly created directory, never a substituted path.
    const current = lstatSync(home, { bigint: true });
    assert(isAbsolute(home) && dirname(home) === parent && basename(home).startsWith(prefix) &&
      basename(home).length === prefix.length + 6 && realpathSync(home) === home &&
      current.isDirectory() && !current.isSymbolicLink() &&
      created.dev === current.dev && created.ino === current.ino,
    'Refusing to clean an unexpected test path');
    rmSync(home, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log('Isolated App Server passed: manual, empty, category fallback, truncated preview, project conflict, declared project, linked request, restore, repeat and cross-thread protection.');
}

if (!process.env.NODE_TEST_CONTEXT) await main();
