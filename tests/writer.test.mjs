import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { onStart } from '../src/startup.mjs';
import { proposal } from '../auto-write.mjs';

const cwd = process.cwd();
const id = '72345678-0000-7000-8000-123456789abc';
const script = join(import.meta.dirname, '..', 'rename.mjs');
const writer = join(import.meta.dirname, '..', 'auto-write.mjs');
const input = { project: "O'Neil", category: '', topic: '导出文件命名' };
const instruction = onStart({ session_id: id, cwd, hook_event_name: 'SessionStart', source: 'startup' }, script)
  .hookSpecificOutput.additionalContext;
const command = instruction.split('\n').find(line => line.includes(' | node '))
  .replace('项目简称', "O''Neil").replace('主题分类', '').replace('任务主题', input.topic);
const start = command.match(/--start '([\d.a-f]+)'/)[1];
const result = { status: 'proposed', start, input };
const event = { hook_event_name: 'PostToolUse', session_id: id, cwd, tool_name: 'Bash',
  tool_input: { command }, tool_response: JSON.stringify(result) + '\r\n' };

test('accepts the literal, single-quoted PowerShell proposal from the startup template', () => {
  assert.deepEqual(proposal(event), { start, input });
  const spaced = command.replace(',"topic"', ', "topic"');
  assert.deepEqual(proposal({ ...event, tool_input: { command: spaced } }), { start, input });
});

test('rejects mixed commands, forged output, mismatched roots, and remote/subagent calls', () => {
  for (const change of [
    { hook_event_name: 'PreToolUse' }, { tool_name: 'apply_patch' }, { session_id: id.replace('7', '9') },
    { cwd: join(cwd, 'nested') }, { agent_id: id }, { agent_type: 'default' },
    { parent_thread_id: id }, { tool_target_is_remote: true },
    ...['Get-Date', 'exit; ' + command, command + '; Get-Date', command.replace('rename.mjs', 'other.mjs'),
      command.replace('auto', 'apply'), command.replace('导出', '导入'), command.replace(start, 'old')
    ].map(command => ({ tool_input: { command } })),
    ...[null, {}, 'error', '{}', event.tool_response + 'noise', JSON.stringify({ ...result, status: 'deferred' }),
      JSON.stringify({ ...result, input: { ...input, expect: 'override' } }),
    ].map(tool_response => ({ tool_response }))
  ]) assert.equal(proposal({ ...event, ...change }), null);
});

test('ignores unrelated and oversized inputs without a CLI, logs, or hook decisions', () => {
  for (const input of ['{', JSON.stringify({ ...event, tool_input: { command: 'Get-Date' } }),
    JSON.stringify({ ...event, noise: 'X'.repeat(66000) })]) {
    const child = spawnSync(process.execPath, [writer], { input, encoding: 'utf8', windowsHide: true, timeout: 4000 });
    assert.equal(child.status, 0);
    assert.equal(child.stderr, '');
    assert.deepEqual(JSON.parse(child.stdout), {});
  }
});

test('even matching untrusted JSON cannot choose a thread, executable, or override', () => {
  const unsafe = { ...input, threadId: id, executable: script, expect: 'PRIVATE_DATA' };
  const payload = { ...event, tool_input: { command: command.replace('"}', '","threadId":"' + id +
    '","executable":' + JSON.stringify(script) + ',"expect":"PRIVATE_DATA"}') },
    tool_response: JSON.stringify({ ...result, input: unsafe }) };
  const child = spawnSync(process.execPath, [writer, join(cwd, 'missing', 'codex.exe')], {
    input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true, timeout: 4000
  });
  assert.equal(child.status, 1);
  assert.equal(child.stderr.trim(), 'Threadmark INPUT');
  assert.equal(child.stdout, '');
});
