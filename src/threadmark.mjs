import { mkdir, lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { buildTitle } from './naming.mjs';
import { eligible, validStart } from './startup.mjs';

export function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

export async function configuredTitle(input, cwd, { automatic = false, evidence } = {}) {
  const root = join(import.meta.dirname, '..');
  const readConfig = async filename => JSON.parse((await readFile(join(root, filename), 'utf8')).replace(/^\uFEFF/, ''));
  let settings, projects;
  try {
    settings = await readConfig('settings.json');
    projects = await readConfig('projects.json');
    // Personal paths and aliases belong outside the shareable configuration.
    const local = await readConfig('projects.local.json').catch(err => {
      if (err.code !== 'ENOENT') throw err;
      return {};
    });
    if (!local || Array.isArray(local) || typeof local !== 'object' ||
        Object.keys(local).some(k => !['aliases', 'paths'].includes(k))) throw new TypeError();
    for (const key of Object.keys(local)) {
      if (!local[key] || typeof local[key] !== 'object' || Array.isArray(local[key])) throw new TypeError();
      projects[key] = { ...projects[key], ...local[key] };
    }
  } catch { fail('CONFIG', '无法读取题签的 JSON 配置。'); }
  try {
    return buildTitle(input, { cwd, settings, projects, automatic, evidence });
  } catch {
    fail('INPUT', '请检查项目、主题及配置。字段不能含路径、竖线、控制字符或疑似敏感信息。');
  }
}

function normalize(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null;
  const full = resolve(path);
  return process.platform === 'win32' ? full.replace(/^\\\\\?\\/, '').toLowerCase() : full;
}

// The naming payload must never select a thread, an executable or a workspace.
export function currentContext(env, cwd) {
  const id = env.CODEX_THREAD_ID;
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id ?? '') ||
      env.CODEX_SESSION_ID !== id || !normalize(cwd)) {
    fail('NO_ROOT', '请在当前 Codex 主会话的原工作目录中运行。未核实会话，已停止。');
  }
  return localContext(id, cwd, env.CODEX_APP_RUNTIME_CLI_PATH || env.CODEX_CLI_PATH, env);
}

export function localContext(id, cwd, executable, env) {
  if (!normalize(executable) || !/^codex(?:\.exe)?$/i.test(basename(executable))) {
    fail('NO_CLI', '未找到当前 Codex 提供的可执行文件绝对路径。');
  }
  const home = env.CODEX_HOME || join(homedir(), '.codex');
  if (!normalize(home)) fail('NO_HOME', 'Codex 用户目录必须是绝对路径。');
  return { id, executable, cwd, home, origin: env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE };
}

function verify(t, { id, cwd, home, origin }) {
  const file = normalize(t?.path);
  const path = file && relative(normalize(join(home, 'sessions')), file);
  if (t?.id !== id || t.sessionId !== id || t.parentThreadId != null || t.forkedFromId != null ||
      t.ephemeral !== false || !['vscode', 'cli'].includes(t.source) ||
      (origin && t.originator !== origin) || normalize(t.cwd) !== normalize(cwd) ||
      !path || isAbsolute(path) || path.startsWith('..' + sep) || path === '..' ||
      !Array.isArray(t.turns) || t.turns.length || t.status?.type === 'systemError' ||
      !Object.hasOwn(t, 'name') || !(t.name === null || typeof t.name === 'string')) {
    fail('THREAD_MISMATCH', '会话身份、来源、目录或存储状态不符，已停止。');
  }
  return t;
}

const fingerprint = name => createHash('sha256').update(name, 'utf8').digest('hex');

// Version 2 never persists the placeholder. Reconstruct it from fresh metadata.
function originalName(record, thread) {
  if (record?.version !== 2) return record?.before;
  const name = thread.placeholder;
  return name && fingerprint(name) === record.placeholderHash ? name : undefined;
}

async function readRecord(file, id) {
  let value;
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 65536) throw new Error();
    value = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    fail('BAD_RECORD', '无法安全读取本会话的恢复记录，已停止。');
  }
  const plain = value?.version === 1 && (value.before === null || typeof value.before === 'string') &&
    value.before !== value.title;
  const hashed = value?.version === 2 && !Object.hasOwn(value, 'before') &&
    typeof value.placeholderHash === 'string' && /^[a-f0-9]{64}$/.test(value.placeholderHash);
  if ((!plain && !hashed) || value.id !== id || typeof value.title !== 'string' || !value.title) {
    fail('BAD_RECORD', '恢复记录校验失败，已停止。');
  }
  return value;
}

// Keep the first turn open briefly for the asynchronous hook. Only a committed
// journal follows setName + read-back. Never echo a title or issue a second set.
export async function receipt(stateDir, env, cwd, start) {
  const id = env.CODEX_THREAD_ID;
  if (env.CODEX_SESSION_ID !== id || !validStart(start, id, cwd)) {
    return { status: 'protected', reason: 'not_new_root' };
  }
  const file = join(stateDir, id + '.json');
  for (const delay of [0, 80, 150, 300, 500, 750]) {
    if (delay) await wait(delay);
    if (await readRecord(file, id)) return { status: 'saved' };
  }
  return { status: 'unconfirmed' };
}

async function loadRecord(file, id) {
  // Only a verified write can be undone. A lost reply cannot prove ownership.
  for (const phase of ['.pending', '', '.restored']) {
    const value = await readRecord(file + phase, id);
    if (value) return { ...value, phase };
  }
  return null;
}

// A write-once journal survives a lost RPC reply. Never retry the set automatically.
async function remember(file, record) {
  const data = JSON.stringify(record) + '\n';
  if (Buffer.byteLength(data) > 65536) fail('TOO_LARGE', '恢复记录过长，已停止。');
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function withLock(file, job) {
  let lock;
  try {
    lock = await open(file, 'wx', 0o600);
  } catch (err) {
    if (err.code === 'EEXIST') fail('BUSY', '已有同一会话的改名任务或遗留锁，未重复执行。');
    throw err;
  }
  try {
    return await job();
  } finally {
    await lock.close();
    await unlink(file);
  }
}

function inspect(name, record, original) {
  if (!record) return name ? 'protected' : 'untitled';
  if (record.phase === '.pending') return 'uncertain';
  if (record.phase !== '.restored' && name === record.title) return 'named';
  return name === original ? 'original' : 'external_change';
}

export async function runAction(api, context, stateDir, { command, title, expect, start, proposal, desktop, sync }) {
  if (!['status', 'apply', 'restore', 'auto', 'sidebar'].includes(command)) fail('BAD_ACTION', '未知操作。');
  if (['apply', 'auto'].includes(command) && (typeof title !== 'string' || !title.trim())) {
    fail('NO_TITLE', '缺少新标题。');
  }
  const { id } = context;
  const read = async () => verify(await api.readThread(id, proposal ? (proposal.project ?? '') : undefined), context);
  const recordFile = join(stateDir, id + '.json');
  const initial = await read();
  const before = initial.name;
  if (command === 'auto' && (expect !== undefined || !eligible(start, context, initial))) {
    return { status: 'protected', reason: 'not_new_root' };
  }
  if (command === 'auto' && proposal) {
    const evidence = initial.projectEvidence;
    if (!evidence) return { status: 'protected', reason: 'missing_evidence' };
    const resolved = await configuredTitle(proposal, context.cwd, { automatic: true, evidence });
    if (!resolved.title) return { status: 'protected', reason: resolved.reason };
    title = resolved.title;
  }
  const folder = await lstat(stateDir).catch(err => {
    if (err.code !== 'ENOENT') throw err;
  });
  if (folder && !folder.isDirectory()) fail('BAD_FOLDER', '状态目录不可用。');
  const record = await loadRecord(recordFile, id);
  const original = originalName(record, initial);
  const state = inspect(before, record, original);
  if (command === 'status') {
    return { status: state, name: before, canRestore: state === 'named' && !!original };
  }
  if (command === 'sidebar') {
    // Never accept names from the command line or send the preview to stdout.
    if (record && state !== 'named') return { status: 'protected', reason: state };
    if (initial.source !== 'vscode' || !/^[^|\p{C}]+ \| [^|\p{C}]+$/u.test(before ?? '')) {
      return { status: 'protected', reason: 'no_saved_title' };
    }
    const previous = record?.version === 2 ? original : original ?? initial.placeholder;
    if (!previous || previous === before || /[\p{C}]/u.test(previous)) {
      return { status: 'protected', reason: 'placeholder_unavailable' };
    }
    const unchanged = async () => {
      const fresh = await read();
      return fresh.name === before && fresh.placeholder === initial.placeholder;
    };
    const changed = { status: 'protected', reason: 'name_changed' };
    const check = async () => {
      if (sync === true && !await unchanged()) return changed;
      const status = await desktop({ previous, saved: before, sync: sync === true });
      return await unchanged() ? { status } : changed;
    };
    if (sync !== true) return check();
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    return withLock(join(stateDir, id + '.lock'), check);
  }

  const placeholder = command === 'auto' && !!before && before === initial.placeholder;
  let target;
  if (command === 'restore') {
    if (!record) return { status: 'no_record' };
    if (state === 'original') return { status: 'already_original' };
    if (state !== 'named') return { status: 'protected', reason: state };
    if (record.version === 2 && !original) return { status: 'protected', reason: 'placeholder_unavailable' };
    if (!original) return { status: 'no_original_name' };
    target = original;
  } else {
    if (title === before) return { status: 'unchanged' };
    if (record) return { status: 'protected', reason: state };
    if (expect !== undefined ? before !== expect : !!before && !placeholder) {
      return { status: 'protected', reason: expect === undefined ? 'existing_name' : 'name_changed' };
    }
    target = title;
  }

  async function recheck() {
    const current = await read();
    if (current.name !== before) return 'name_changed';
    if (proposal && current.projectEvidence !== initial.projectEvidence) return 'project_changed';
    if (command === 'auto' && !eligible(start, context, current)) return 'not_new_root';
    if ((placeholder && current.placeholder !== before) ||
        (record?.version === 2 && current.placeholder !== target)) return 'placeholder_unavailable';
  }

  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  if (!(await lstat(stateDir)).isDirectory()) fail('BAD_FOLDER', '状态目录不可用。');
  return withLock(join(stateDir, id + '.lock'), async () => {
    const latest = await loadRecord(recordFile, id);
    if (latest?.phase !== record?.phase || latest?.before !== record?.before ||
        latest?.placeholderHash !== record?.placeholderHash || latest?.title !== record?.title) {
      return { status: 'protected', reason: 'already_processed' };
    }
    let reason = await recheck();
    if (reason) return { status: 'protected', reason };
    const pendingFile = recordFile + '.pending';
    if (!record) await remember(pendingFile, placeholder
      ? { version: 2, id, placeholderHash: fingerprint(before), title: target }
      : { version: 1, id, before, title: target });
    // The App Server has no conditional set. Check again immediately before writing.
    let sent = false;
    try {
      reason = await recheck();
      if (reason) return { status: 'protected', reason };
      sent = true;
      await api.setName(id, target);
      if ((await read()).name === target) {
        if (record) await rename(recordFile, recordFile + '.restored');
        else await rename(pendingFile, recordFile);
        return { status: command === 'restore' ? 'restored' : 'renamed', name: record?.version === 2 ? null : target };
      }
    } catch (err) {
      if (!sent) throw err;
      // A timeout may have happened after commit. Keep the journal and require a read.
    } finally {
      if (!sent && !record) await unlink(pendingFile);
    }
    fail('UNVERIFIED', '写入结果未确认。请先运行 status 核对，不要重复写入。');
  });
}
