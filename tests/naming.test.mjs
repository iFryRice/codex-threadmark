import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTitle, projectEvidence } from '../src/naming.mjs';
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

test('automatic categories only fill a missing project for standalone questions', () => {
  const input = { project: '', category: '硬件', topic: '鼠标选购' };
  const auto = { automatic: true, evidence: projectEvidence('怎样选择无线鼠标和有线鼠标？', '') };
  assert.equal(build(input, { automatic: true }).title, '硬件 | 鼠标选购');
  assert.equal(build(input, auto).title, '硬件 | 鼠标选购');
  assert.equal(build({ ...input, category: 'AI工具', topic: '语音转写' }, auto).title, 'AI工具 | 语音转写');
  assert.equal(build(input, { ...auto, cwd: 'X:/Atlas/src' }).project, 'Atlas');
  const mapped = { ...projects, paths: { 'X:/Demo': '示例' } };
  assert.equal(build(input, { ...auto, projects: mapped }).project, '示例');
  assert.equal(build({ ...input, project: 'Orchid' }, { ...auto, projects: mapped,
    evidence: projectEvidence('为 Orchid 项目采购鼠标', 'Orchid') }).project, 'Orchid');
  for (const preview of ['为 Orchid 项目采购鼠标', '', '[示例](codex://threads/invalid)']) {
    assert.equal(build(input, { ...auto, evidence: projectEvidence(preview, '') }).title, null);
  }
  assert.equal(build(input, { ...auto, evidence: projectEvidence('仅供参考', '', 'Atlas') }).title, null);
  assert.equal(build({ ...input, project: 'Guess' }, auto).title, null);
  assert.equal(build({ ...input, category: 'Inbox' }, auto).title, null);
  assert.equal(build({ ...input, category: '主题分类' }, auto).reason, 'placeholder');
  assert.throws(() => build(input), TypeError);
  for (const category of ['硬件 | 软件', '2026', 'a b', '超过八个字的分类名称', 'C:/data', {}]) {
    assert.throws(() => build({ ...input, category }, auto), TypeError);
  }
});

test('a configured workspace wins over guesses only in automatic mode', () => {
  const mapped = { ...projects, paths: { 'X:/Demo': '示例', 'X:/Demo/Report': '项目报表' } };
  const cwd = 'x:\\Demo\\Report\\src';
  const guess = { project: '销售趋势', topic: '图表汇总' };
  const auto = { cwd, projects: mapped, automatic: true };
  assert.equal(build(guess, auto).title, '项目报表 | 图表汇总');
  assert.equal(build(guess, { ...auto, cwd: '\\\\?\\X:\\Demo\\Report' }).project, '项目报表');
  assert.equal(build({ ...guess, project: '项目简称' }, auto).reason, 'placeholder');
  assert.equal(build(guess, { ...auto, cwd: 'X:/Demo/Reports' }).project, '示例');
  assert.equal(build(guess, { ...auto, cwd: 'X:/Inbox' }).project, '销售趋势');
  assert.equal(build(guess, { ...auto, automatic: false }).project, '销售趋势');
  assert.throws(() => build({ ...guess, project: 'bad|name' }, auto), TypeError);
});

test('explicit user project wins, ungrounded guesses defer to settings and ambiguity skips', () => {
  const auto = (preview, project) => build({ project, topic: '展品编号规则' }, {
    cwd: 'X:/Demo/Analysis/sub', automatic: true, evidence: projectEvidence(preview, project),
    projects: { ...projects, paths: { 'X:/Demo/Analysis': '示例评测' } }
  });
  assert.equal(auto('我正在做 Orchid 项目，请设计展品编号规则。', 'Orchid').title, 'Orchid | 展品编号规则');
  assert.equal(auto('项目名称：Orchid，制定编号规则。', 'Orchid').project, 'Orchid');
  assert.equal(auto('For project Orchid, suggest a rule.', 'Orchid').project, 'Orchid');
  assert.equal(auto('编号命名建议', '').project, '示例评测');
  assert.equal(auto('比较两种方法', '自造项目名').project, '示例评测');
  for (const [prompt, suggestion] of [
    ['我正在做 Orchid 项目', '示例评测'], ['我正在做 Orchid 项目', ''],
    ['请参考 Orchid 项目说明', 'Orchid'], ['请对比 Orchid 项目和 Atlas 项目', 'Orchid'],
    ['我在做 OrchidPlus 项目', 'Orchid'], ['看看 Orchid 的编号规则', 'Orchid'],
  ]) assert.equal(auto(prompt, suggestion).title, null);
  assert.equal(build({ project: '', topic: '编号' }, {
    cwd: 'X:/Unmapped/TopicName', automatic: true, evidence: 'absent'
  }).title, null);
});

test('a linked project can be referred to without repeating its name', () => {
  const linked = (text, name = 'Atlas') => projectEvidence(text, name, 'Atlas');
  const followup = '沿用这个项目，给展厅设计一张清点表。';
  assert.equal(linked(followup), 'mentioned');
  assert.equal(linked('继续该项目。请补充列名。'), 'mentioned');
  assert.equal(linked('Continue this project, add a checklist.'), 'mentioned');
  assert.equal(linked('接着做清点表。'), 'mentioned');
  assert.equal(linked(followup, 'Orchid'), 'conflict');
  assert.equal(projectEvidence(followup, 'Atlas'), 'conflict');
  for (const request of ['这个项目叫 Orchid。', '这个项目：Orchid', '为 Orchid 项目整理清单。',
    '参考这个项目，实际为 Orchid 项目整理清单。']) {
    assert.equal(linked(request), 'conflict');
    assert.equal(linked(request, 'Orchid'), 'declared');
  }
  assert.equal(linked('不要沿用这个项目，另起一份。'), 'conflict');
  assert.equal(linked('请改做成本项目，按季度汇总。'), 'conflict');
  assert.equal(linked('比较 Atlas 项目和 Orchid 项目。'), 'conflict');
  const mapped = { ...projects, paths: { 'X:/Demo': 'Orchid' } };
  assert.equal(build({ project: 'Atlas', topic: '清点表' },
    { projects: mapped, automatic: true, evidence: linked(followup) }).title, null);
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
