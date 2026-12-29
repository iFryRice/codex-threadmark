#!/usr/bin/env node
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { withAppServer } from './src/app-server.mjs';
import { validStart } from './src/startup.mjs';
import { configuredTitle, currentContext, fail, receipt, runAction } from './src/threadmark.mjs';

const root = import.meta.dirname;
const usage = [
  '题签 · Codex Threadmark',
  '在对话原工作目录中使用以下脚本路径，无需切换目录。',
  'node "' + process.argv[1] + '" <操作> [参数]',
  '  preview [--project 项目] --topic 主题',
  '  status',
  '  sidebar [--sync]  检查 Windows 桌面侧栏。仅 --sync 尝试同步当前打开的旧标题。',
  '  apply [--project 项目] --topic 主题 [--expect 既有标题]',
  '  restore',
  '',
  'preview 完全离线。其余命令只操作当前 Codex 主会话。',
  'preview / apply 可用 --stdin 代替项目和主题参数，从标准输入读取 UTF-8 JSON。',
  'apply 默认保留已有标题。仅在用户明确指定覆盖该原名时才用 --expect。',
  'restore 仅在当前标题仍是工具写入的标题且有非空原名时生效。'
].join('\n');

function parse(argv) {
  const [command, ...args] = argv;
  if (!['preview', 'apply', 'auto', 'receipt', 'status', 'restore', 'sidebar'].includes(command)) fail('USAGE', usage);
  const options = {};
  if (command === 'sidebar') options.sync = { type: 'boolean' };
  if (['preview', 'apply', 'auto'].includes(command)) {
    options.project = { type: 'string' };
    options.topic = { type: 'string' };
    options.stdin = { type: 'boolean' };
  }
  if (command === 'apply') options.expect = { type: 'string' };
  if (['auto', 'receipt'].includes(command)) options.start = { type: 'string' };
  let parsed;
  try {
    parsed = parseArgs({ args, options, strict: true, allowPositionals: false, tokens: true });
  } catch { fail('USAGE', usage); }
  const { values, tokens } = parsed;
  if ((command === 'auto' && (!values.start || !values.stdin)) ||
      (command === 'receipt' && !values.start) ||
      tokens.length !== Object.keys(values).length ||
      (values.stdin && (values.project !== undefined || values.topic !== undefined)) ||
      (values.expect !== undefined && (!values.expect.trim() || /[\p{Cc}\p{Cf}]/u.test(values.expect)))) {
    fail('USAGE', usage);
  }
  return { command, ...values };
}

async function fromStdin() {
  if (process.stdin.isTTY) fail('INPUT', '请通过管道传入一份 JSON。');
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 8192) fail('INPUT', '输入超过 8192 字节。');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch { fail('INPUT', '需要有效的 UTF-8 JSON。'); }
}

async function main(argv) {
  const args = parse(argv);
  if (args.command === 'receipt') return receipt(join(root, '.state'), process.env, process.cwd(), args.start);
  let proposed;
  if (['preview', 'apply', 'auto'].includes(args.command)) {
    const input = args.stdin ? await fromStdin() : { project: args.project, topic: args.topic };
    proposed = await configuredTitle(input, process.cwd(), { automatic: args.command === 'auto' });
    if (!proposed.title) return { status: 'deferred', reason: proposed.reason };
    if (args.command === 'auto') {
      if (proposed.project === '项目简称' || proposed.topic === '任务主题') {
        return { status: 'deferred', reason: 'placeholder' };
      }
      const { CODEX_THREAD_ID: id, CODEX_SESSION_ID: session } = process.env;
      if (session !== id || !validStart(args.start, id, process.cwd())) {
        return { status: 'protected', reason: 'not_new_root' };
      }
      // No profile, App Server or journal access from the sandbox.
      return { status: 'proposed', start: args.start, input };
    }
    if (args.command === 'preview') return { status: 'preview', ...proposed };
  }
  const context = currentContext(process.env, process.cwd());
  const desktop = args.command === 'sidebar' ? (await import('./src/sidebar.mjs')).checkSidebar : undefined;
  const result = await withAppServer(context.executable, api =>
    runAction(api, context, join(root, '.state'), {
      command: args.command, title: proposed?.title, expect: args.expect, desktop, sync: args.sync
    })
  );
  if (proposed?.warnings.length) result.warnings = proposed.warnings;
  return result;
}

if (process.argv.length === 2 || ['--help', '-h', 'help'].includes(process.argv[2])) {
  console.log(usage);
} else {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))));
  } catch (error) {
    const known = /^(?:APP_SERVER_\w+|INPUT|CONFIG|NO_ROOT|NO_HOME|NO_CLI|BAD_RECORD|BAD_FOLDER|BUSY|THREAD_MISMATCH|UNVERIFIED|TOO_LARGE|USAGE)$/;
    const code = known.test(error.code) ? error.code : 'LOCAL_ERROR';
    const message = code === 'LOCAL_ERROR' ? '本地操作失败。检查状态目录权限、磁盘空间和运行环境。' : error.message;
    console.error(JSON.stringify({ status: 'error', code, message }));
    process.exitCode = 1;
  }
}
