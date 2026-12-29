import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const tool = join(import.meta.dirname, '..', 'rename.mjs');
function run(args, input) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('CODEX_')) delete env[key];
  const child = spawnSync(process.execPath, [tool, ...args], {
    input, cwd: tmpdir(), env, encoding: 'utf8', timeout: 6000, windowsHide: true
  });
  assert.ifError(child.error);
  return child;
}

test('preview supports UTF-8 via stdin without any Codex session', () => {
  const child = run(['preview', '--stdin'], '{"project":"Atlas","topic":"双语翻译"}');
  assert.equal(child.status, 0);
  assert.equal(JSON.parse(child.stdout).title, 'Atlas | 双语翻译');
  assert.equal(child.stderr, '');
});

test('empty intent and incomplete intent are deferred without opening App Server', () => {
  for (const [input, reason] of [['{"ready":false}', 'not_ready'], ['{}', 'missing_topic']]) {
    const child = run(['apply', '--stdin'], input);
    assert.equal(child.status, 0);
    assert.deepEqual(JSON.parse(child.stdout), { status: 'deferred', reason });
  }
});

test('unknown flags, mixed sources and model-supplied overrides are refused', () => {
  for (const args of [
    ['apply', '--thread-id', 'some'], ['preview', '--stdin', '--topic', 'x'],
    ['restore', '--expect', 'other'], ['status', '--topic', 'x'],
    ['apply', '--topic', 'first', '--topic', 'second'],
    ['apply', '--stdin'], ['preview', '--stdin'], ['auto', '--sync'], ['sidebar', '--expect', 'override'],
    ['sidebar', '--thread-id', 'other'], ['sidebar', '--stdin'], ['sidebar', '--sync', '--sync']
  ]) {
    const child = run(args, '{"project":"demo","topic":"a","expect":"PRIVATE_DATA"}');
    assert.equal(child.status, 1);
    assert.match(JSON.parse(child.stderr).code, /^(USAGE|INPUT)$/);
    assert.doesNotMatch(child.stdout + child.stderr, /PRIVATE_DATA/);
  }
});

test('regular shells cannot read or write random sessions', () => {
  const r = run(['apply', '--project', 'Codex', '--topic', '会话自动命名']);
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stderr).code, 'NO_ROOT');
});

test('does not echo arbitrary input in diagnostics', () => {
  for (const input of ['{"topic":"SECRET_DATA"} broken', '{"project":"Codex","topic":"token=SECRET_DATA"}',
    'SECRET_DATA'.repeat(1000)]) {
    const r = run(['preview', '--stdin'], input);
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stderr).code, 'INPUT');
    assert.doesNotMatch(r.stderr + r.stdout, /SECRET_DATA/);
  }
});
