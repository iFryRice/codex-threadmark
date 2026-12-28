import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTitle } from '../src/naming.mjs';
import settings from '../settings.json' with { type: 'json' };
import projects from '../projects.json' with { type: 'json' };

const config = { cwd: 'X:\\Demo\\Inbox', settings, projects };
const build = (input, options = {}) => buildTitle(input, { ...config, ...options });
const infer = cwd => build({ topic: '任务' }, { cwd });

test('outputs precisely two canonical fields with ASCII spaces around a single ASCII pipe', () => {
  assert.deepEqual(build({ project: '  codex  ', topic: ' 会话自动命名　' }), {
    title: 'Codex | 会话自动命名', project: 'Codex', topic: '会话自动命名', warnings: []
  });
  assert.equal(build({ project: 'atlas', topic: 'Obsidian   导出' }).title, 'Atlas | Obsidian 导出');
  assert.equal(build({ project: '20240101_demo_benchmark', topic: '模型输出评估' }).title,
    '示例评测 | 模型输出评估');
  assert.equal(build({ project: 'Codex', topic: 'I/O 优化' },
    { cwd: 'X:/Demo/Examples/Atlas' }).title, 'Codex | I/O 优化');
  assert.equal(build({ project: 'Codex', topic: 'task-scheduling' }).title, 'Codex | task-scheduling');
});

test('waits for intent and leaves generic locations unnamed', () => {
  assert.deepEqual(build({ project: null, topic: null, ready: false }), { title: null, reason: 'not_ready' });
  assert.deepEqual(build({ project: 'Atlas', topic: '  ' }), { title: null, reason: 'missing_topic' });
  assert.deepEqual(build({ topic: '任务', project: 'Inbox' }), { title: null, reason: 'missing_project' });
  for (const cwd of ['D:', 'F:\\', '/', '\\\\host\\share', 'C:\\Users\\user', '/home/tester', '.',
    'X:/Projects/', 'x:/demo/INBOX', '/tmp', 'X:/Demo/20240102', 'D:/work/src']) {
    assert.deepEqual(infer(cwd), { title: null, reason: 'missing_project' });
  }
});

test('resolves qualified folders, dated directory names and known ancestor aliases', () => {
  assert.equal(infer('X:\\Demo\\20240101_demo_benchmark_v2.1\\src').project, '示例评测');
  assert.equal(infer('C:\\Users\\tester\\.codex').project, 'Codex');
  assert.equal(infer('X:/Demo/20240102_科研工作流_v2/').project, '科研工作流');
  assert.equal(infer('/tmp/20240102_MyProject-v1.4.3').project, 'MyProject');
  assert.equal(infer('X:/Demo/Examples/Atlas.git').project, 'Atlas.git');
  assert.equal(infer('X:/Demo/Examples/Atlas/assets').project, 'Atlas');
});

test('path mappings use the longest directory boundary, insensitive to Windows case', () => {
  const localProjects = { ...projects, paths: {
    'D:\\Cases\\Example': '短路径',
    'd:/cases/example/child': '长路径',
    'D:\\CASES': '基础',
    '/case': '小写'
  } };
  const from = cwd => build({ topic: '任务' }, { cwd, projects: localProjects }).project;
  assert.equal(from('D:/CASES/EXAMPLE/child/../Child/src'), '长路径');
  assert.equal(from('d:/cases/example/child-other'), '短路径');
  assert.equal(from('d:/cases/examples/src'), '基础');
  assert.equal(from('d:/cases/example'), '短路径');
  assert.equal(from('/Case/Example'), 'Example');
});

test('blocks malformed structures without accepting arbitrary model-supplied metadata', () => {
  for (const input of [null, [], 42, true, new Date(), { ready: 'yes' }, { topic: {} },
    { project: [], topic: '主题' }, { topic: 8 }, { topic: '任务', role: '分析' },
    { topic: '任务', threadId: 'wrong' }, { title: 'x' }]) {
    assert.throws(() => build(input), TypeError);
  }
});

test('rejects embedded delimiters, invisible text, paths and obvious secrets without echoing them', () => {
  for (const example of ['a|b', 'a｜b', 'c¦d', 'a\nb', 'a\tb', 'a\u0000b', 'a\u202eb', 'a\u2028b',
    'C:\\Users\\tester', 'D:/private/file', '/home/tester', '../private', 'https://example.org',
    'sk-test-1234567890', 'token=example', 'api_key:abc', '密码：测试', 'Bearer abcdef',
    '13800000000', '11000020000101123X', 'tester@example.org']) {
    for (const input of [{ project: example, topic: '讨论' }, { project: 'Codex', topic: example }]) {
      assert.throws(() => build(input), { name: 'TypeError', message: 'Invalid or sensitive title field' });
    }
  }
});

test('soft width limits return warnings and preserve the full name', () => {
  const project = '一个较长的项目名称';
  const topic = '必须完整保留信息而不随意截断任务名';
  const result = build({ project, topic });
  assert.equal(result.title, project + ' | ' + topic);
  assert.deepEqual(result.warnings, ['project_long', 'topic_long', 'title_long']);
  assert.deepEqual(build({ project: 'Codex', topic: '123456789012345678901234' }).warnings, []);
});

test('malformed alias, path and limit configurations fail clearly', () => {
  for (const options of [
    { projects: { ...projects, aliases: { bad: 12 } } },
    { projects: { ...projects, paths: { '../../': 'bad' } } },
    { settings: { ...settings, projectSoftLimit: 0 } }
  ]) {
    assert.throws(() => build({ topic: '任务' }, { cwd: 'X:/Demo/SomeProject', ...options }), TypeError);
  }
});
