import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const windowsTest = process.platform === 'win32' ? test : test.skip;
const shell = 'pwsh.exe';
const read = file => readFileSync(file, 'utf8');

function fixture(t, project = '题签 安装目录') {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'threadmark-registration-'));
  const original = lstatSync(root, { bigint: true });
  t.after(() => {
    const current = lstatSync(root, { bigint: true });
    assert.equal(dirname(root), parent);
    assert.equal(realpathSync(root), root);
    assert(current.isDirectory() && !current.isSymbolicLink() &&
      original.dev === current.dev && original.ino === current.ino);
    rmSync(root, { recursive: true, maxRetries: 3 });
  });
  const profile = join(root, '测试 profile');
  const home = join(root, '隔离配置');
  const tool = join(root, project);
  for (const dir of [profile, home, tool]) mkdirSync(dir);
  const file = join(home, 'hooks.json');
  const script = join(tool, 'Enable-Threadmark.ps1');
  copyFileSync(join(import.meta.dirname, '..', 'Enable-Threadmark.ps1'), script);
  writeFileSync(join(tool, 'auto-start.mjs'), 'process.stdout.write("mock-started")');
  writeFileSync(join(tool, 'auto-write.mjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  const cli = join(profile, 'codex.exe');
  writeFileSync(cli, 'mock executable, never run');
  const env = {
    SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: process.env.PATH,
    PATHEXT: process.env.PATHEXT, TEMP: root, TMP: root, HOME: profile, USERPROFILE: profile,
    APPDATA: profile, LOCALAPPDATA: profile, CODEX_HOME: home,
    CODEX_APP_RUNTIME_CLI_PATH: cli, TEST_REGISTRATION_SCRIPT: script,
  };
  const run = (program, args) => spawnSync(program, args, {
    env, cwd: tool, windowsHide: true, shell: false, encoding: 'utf8', timeout: 20000,
    // cmd parses a raw command line, not C-runtime-escaped argv.
    windowsVerbatimArguments: program === env.ComSpec,
  });
  function action(mode, expected = 0, cliPath) {
    env.TEST_CODEX_PATH = cliPath || '';
    const args = ['-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; & $env:TEST_REGISTRATION_SCRIPT' +
      (mode ? ' -Action ' + mode : '') + (cliPath ? ' -CodexPath $env:TEST_CODEX_PATH' : '') +
      ' | ConvertTo-Json -Compress'];
    const res = run(shell, args);
    assert.ifError(res.error);
    assert.equal(res.status, expected, res.stderr || res.stdout || mode);
    if (!expected) return JSON.parse(res.stdout);
  }
  return { home, file, action, run, env, profile, tool, cli };
}

windowsTest('upgrades the original startup hook in place and preserves unrelated registrations', t => {
  const { home, file, action, run, env, tool, cli } = fixture(t);
  const unrelated = { hooks: [{ type: 'command', command: 'old', timeout: 9 }], extra: 7 };
  const otherProject = { hooks: [{ type: 'command', command: 'node "D:\\Other\\auto-write.mjs"' }] };
  const originalHandler = {
    type: 'command', command: env.ComSpec + ' /d /v:off /s /c call "' + process.execPath +
      '" "' + join(tool, 'auto-start.mjs') + '"', timeout: 3,
  };
  const startup = { matcher: '^startup$', hooks: [originalHandler] };
  const seed = { extra: { date: '2026-12-12T14:10:30Z' }, hooks: {
    SessionStart: [unrelated, startup, otherProject], UserPromptSubmit: [unrelated],
    Stop: [unrelated], PostToolUse: [unrelated, otherProject],
  } };
  const original = '\uFEFF' + JSON.stringify(seed);
  writeFileSync(file, original);
  const before = action();
  assert.equal(before.Registered, false);
  assert.equal(before.StartupRegistered, true);
  assert.equal(before.WriterRegistered, false);
  assert.equal(read(file), original);
  const enabled = action('Enable');
  assert(enabled.Registered && enabled.StartupRegistered && enabled.WriterRegistered && enabled.Changed);
  const after = read(file);
  const updated = JSON.parse(after);
  const added = updated.hooks.PostToolUse.pop();
  assert.deepEqual(updated, seed);
  assert.equal(added.matcher, '^Bash$');
  assert.equal(added.hooks.length, 1);
  const [handler] = added.hooks;
  assert.equal(handler.type, 'command');
  assert.equal(handler.timeout, 20);
  assert.equal(handler.async, true);
  assert(handler.command.includes('题签 安装目录'));
  for (const [exe, args] of [
    [env.ComSpec, ['/d', '/s', '/c', handler.command]],
    [shell, ['-NoProfile', '-NonInteractive', '-Command', handler.command]],
  ]) {
    const response = run(exe, args);
    assert.ifError(response.error);
    assert.equal(response.status, 0, response.stderr);
    assert.deepEqual(JSON.parse(response.stdout), [cli]);
  }
  assert.equal(action('Enable').Changed, false);
  assert.equal(read(file), after);
  const dir = join(home, 'threadmark-backups');
  const copies = () => readdirSync(dir).map(name => read(join(dir, name)));
  assert.deepEqual(copies(), [original]);
  const removed = action('Disable');
  assert(!removed.Registered && !removed.StartupRegistered && !removed.WriterRegistered);
  const disabled = read(file);
  seed.hooks.SessionStart.splice(1, 1);
  assert.deepEqual(JSON.parse(disabled), seed);
  action('Disable');
  assert.equal(read(file), disabled);
  assert.deepEqual(copies().sort(), [original, after].sort());
  assert(!existsSync(join(home, 'config.toml')));
});

windowsTest('invalid, edited and duplicate registrations are never replaced', t => {
  const { home, file, action } = fixture(t);
  action('Check');
  assert(!existsSync(file));
  action('Enable');
  const entry = JSON.parse(read(file)).hooks.SessionStart[0];
  const writer = JSON.parse(read(file)).hooks.PostToolUse[0];
  const edited = structuredClone(writer);
  edited.hooks[0].async = false;
  const changed = structuredClone(entry);
  changed.hooks[0].timeout = 20;
  for (const [mode, bad] of [
    ['Enable', '{broken'],
    ['Disable', JSON.stringify({ hooks: { SessionStart: [changed] } })],
    ['Enable', JSON.stringify({ hooks: { SessionStart: [entry, entry] } })],
    ['Enable', JSON.stringify({ hooks: { PostToolUse: [writer, writer] } })],
    ['Disable', JSON.stringify({ hooks: { PostToolUse: [edited] } })],
  ]) {
    writeFileSync(file, bad);
    action(mode, 1);
    assert.equal(read(file), bad);
  }
  assert(!existsSync(join(home, 'threadmark-backups')));
});

windowsTest('refuses cmd path expansion in the project name', t => {
  const { file, action } = fixture(t, 'unsafe %TEMP%');
  action('Enable', 1);
  assert(!existsSync(file));
});

windowsTest('pins the selected local CLI and rejects missing or expandable locations', t => {
  const { file, action, home, cli, env } = fixture(t);
  const bad = join(home, 'unsafe %TEMP%');
  mkdirSync(bad);
  writeFileSync(join(bad, 'codex.exe'), 'mock');
  env.CODEX_APP_RUNTIME_CLI_PATH = join(bad, 'codex.exe');
  action('Enable', 1);
  action('Enable', 1, join(home, 'codex.exe'));
  action('Enable', 1, 'codex.exe');
  assert(!existsSync(file));
  assert.equal(action('Enable', 0, cli).Registered, true);
  const config = JSON.parse(read(file));
  config.hooks.SessionStart = [];
  writeFileSync(file, JSON.stringify(config));
  assert(action('Enable', 0, cli).Registered);
  assert.deepEqual(JSON.parse(read(file)).hooks.PostToolUse, config.hooks.PostToolUse);
});
