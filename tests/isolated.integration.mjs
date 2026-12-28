// Explicit local smoke test only. No real profile, model turns or saved chats.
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

const origin = 'codex_threadmark_test';
const initial = '示例对话';
const desired = 'Codex | 会话自动命名';
const config = `model_provider = "test"
model = "test"
[model_providers.test]
name = "test"
base_url = "http://127.0.0.1:1/v1"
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
  for (const file of ['rename.mjs', 'settings.json', 'projects.json']) {
    assert(lstatSync(join(source, file)).isFile());
    copyFileSync(join(source, file), join(target, file));
  }
  for (const file of readdirSync(join(source, 'src'), { withFileTypes: true })) {
    assert(file.isFile(), 'Unexpected non-file in src');
    copyFileSync(join(source, 'src', file.name), join(target, 'src', file.name));
  }
  return join(target, 'rename.mjs');
}

async function seedThread(cli, cwd, env) {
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
    await request('initialize', { clientInfo: { name: origin, version: '1.0.0' } });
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
    await request('thread/name/set', { threadId: thread.id, name: initial });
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
  try {
    const cwd = join(home, 'demo');
    mkdirSync(cwd);
    writeFileSync(join(home, 'config.toml'), config, { flag: 'wx' });
    const tool = copyTool(home);
    const env = environment(home);
    const threadId = await seedThread(cli, cwd, env);
    const testEnv = {
      ...env, CODEX_THREAD_ID: threadId, CODEX_SESSION_ID: threadId,
      CODEX_APP_RUNTIME_CLI_PATH: cli, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: origin,
    };
    function run(...args) {
      const result = spawnSync(process.execPath, [tool, ...args], {
        cwd, env: testEnv, shell: false, windowsHide: true, timeout: 60000,
        killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.ifError(result.error);
      assert.equal(result.status, 0, 'Isolated CLI command failed: ' + args[0]);
      return JSON.parse(result.stdout);
    }
    const apply = ['apply', '--project', 'Codex', '--topic', '会话自动命名'];
    assert.equal(run('status').name, initial);
    assert.equal(run(...apply).status, 'protected');
    assert.equal(run(...apply, '--expect', initial).status, 'renamed');
    assert.equal(run('status').name, desired);
    assert.equal(run('restore').status, 'restored');
    assert.equal(run('status').name, initial);
  } finally {
    // Only remove this run's freshly created directory, never a substituted path.
    const current = lstatSync(home, { bigint: true });
    assert(isAbsolute(home) && dirname(home) === parent && basename(home).startsWith(prefix) &&
      basename(home).length === prefix.length + 6 && realpathSync(home) === home &&
      current.isDirectory() && !current.isSymbolicLink() &&
      created.dev === current.dev && created.ino === current.ino,
    'Refusing to clean an unexpected test path');
    rmSync(home, { recursive: true, maxRetries: 5, retryDelay: 200 });
  }
  console.log('Isolated App Server smoke test passed: protected, renamed, verified, restored.');
}

if (!process.env.NODE_TEST_CONTEXT) await main();
