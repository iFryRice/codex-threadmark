import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { onStart, eligible } from '../src/startup.mjs';

const cwd = process.cwd();
const tool = join(import.meta.dirname, '..', 'rename.mjs');
const startHook = join(import.meta.dirname, '..', 'auto-start.mjs');
const id = '12345678-1234-7234-8000-abcdefabcdef';
const start = { session_id: id, cwd, hook_event_name: 'SessionStart', source: 'startup' };
const now = 1723456789123;
const issued = () => onStart(start, tool, now).hookSpecificOutput.additionalContext
  .match(/--start '([\d.a-f]+)' --stdin/)[1];

test('only fresh main-session startup receives a naming instruction', () => {
  for (const patch of [
    { source: 'resume' }, { source: 'compact' }, { source: 'clear' }, { source: 'fork' },
    { source: 'restart' }, { source: undefined }, { hook_event_name: 'Stop' },
    { session_id: 'bad' }, { agent_id: 'helper' }, { parent_thread_id: 'other' },
    { cwd: 'relative' }, { agent_type: 'worker' }
  ]) assert.deepEqual(onStart({ ...start, ...patch }, tool, now), {});
});

test('context has no private input or thread ID and the instruction uses an absolute path', () => {
  const result = onStart({ ...start, prompt: 'PRIVATE', transcript_path: 'PRIVATE' }, tool, now);
  const { hookEventName, additionalContext } = result.hookSpecificOutput;
  assert.equal(hookEventName, 'SessionStart');
  assert(!additionalContext.includes(id) && !additionalContext.includes('PRIVATE'));
  assert(additionalContext.includes(tool.replaceAll("'", "''")));
  assert.equal(result.continue, undefined);
});

test('an expired, reused, wrong workspace, or historical startup is rejected', () => {
  const token = issued();
  const meta = { createdAt: Math.floor(now / 1000) };
  assert(eligible(token, { id, cwd }, meta, now + 100));
  for (const [context, thread, at] of [
    [{ id: 'other', cwd }, meta, now], [{ id, cwd: join(cwd, 'other') }, meta, now],
    [{ id, cwd }, { createdAt: meta.createdAt - 300 }, now],
    [{ id, cwd }, {}, now], [{ id, cwd }, meta, now + 3600001],
    [{ id, cwd }, meta, now - 10000],
  ]) assert(!eligible(token, context, thread, at));
});

test('malformed input produces no hook control commands or diagnostics', () => {
  for (const input of ['{}', 'bad input', 'x'.repeat(70000), '{"hook_event_name":"SessionStart"}']) {
    const run = spawnSync(process.execPath, [startHook], { input, encoding: 'utf8', timeout: 3000, windowsHide: true });
    assert.equal(run.status, 0);
    assert.equal(run.stderr, '');
    assert.deepEqual(JSON.parse(run.stdout), {});
  }
});

test('auto cannot be used to opt into replacing an existing name', () => {
  const res = spawnSync(process.execPath, [tool, 'auto', '--start', issued(), '--stdin', '--expect', 'old'], {
    env: {}, input: '{"project":"Demo","topic":"test"}', encoding: 'utf8', timeout: 3000, windowsHide: true
  });
  assert.equal(res.status, 1);
  assert.equal(JSON.parse(res.stderr).code, 'USAGE');
});

test('automatic naming refuses verbatim placeholders without a live client', () => {
  const res = spawnSync(process.execPath, [tool, 'auto', '--start', issued(), '--stdin'], {
    env: {}, input: '{"project":"项目简称","topic":"任务主题"}', encoding: 'utf8', timeout: 3000, windowsHide: true
  });
  assert.equal(res.status, 0);
  assert.equal(JSON.parse(res.stdout).reason, 'placeholder');
});
