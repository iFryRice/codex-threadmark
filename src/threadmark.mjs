import { mkdir, lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { eligible } from './startup.mjs';

export function fail(code, message) {
  throw Object.assign(new Error(message), { code });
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
  const executable = env.CODEX_APP_RUNTIME_CLI_PATH || env.CODEX_CLI_PATH;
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
  return t.name;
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
  if (value?.version !== 1 || value.id !== id || typeof value.title !== 'string' || !value.title ||
      !(value.before === null || typeof value.before === 'string') || value.before === value.title) {
    fail('BAD_RECORD', '恢复记录校验失败，已停止。');
  }
  return value;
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

function inspect(name, record) {
  if (!record) return name ? 'protected' : 'untitled';
  if (record.phase === '.pending') return 'uncertain';
  if (record.phase === '.restored') return name === record.before ? 'original' : 'external_change';
  if (name === record.title) return 'named';
  if (name === record.before) return 'original';
  return 'external_change';
}

export async function runAction(api, context, stateDir, { command, title, expect, start }) {
  if (!['status', 'apply', 'restore', 'auto'].includes(command)) fail('BAD_ACTION', '未知操作。');
  if (['apply', 'auto'].includes(command) && (typeof title !== 'string' || !title.trim())) {
    fail('NO_TITLE', '缺少新标题。');
  }
  const { id } = context;
  const read = async () => verify(await api.readThread(id), context);
  const recordFile = join(stateDir, id + '.json');
  const initial = await api.readThread(id);
  const before = verify(initial, context);
  if (command === 'auto' && (expect !== undefined || !eligible(start, context, initial))) {
    return { status: 'protected', reason: 'not_new_root' };
  }
  const folder = await lstat(stateDir).catch(err => {
    if (err.code !== 'ENOENT') throw err;
  });
  if (folder && !folder.isDirectory()) fail('BAD_FOLDER', '状态目录不可用。');
  const record = await loadRecord(recordFile, id);
  const state = inspect(before, record);
  if (command === 'status') {
    return { status: state, name: before, canRestore: state === 'named' && !!record.before };
  }

  let target;
  if (command === 'restore') {
    if (!record) return { status: 'no_record' };
    if (state === 'original') return { status: 'already_original' };
    if (state !== 'named') return { status: 'protected', reason: state };
    if (!record.before) return { status: 'no_original_name' };
    target = record.before;
  } else {
    if (title === before) return { status: 'unchanged' };
    if (record) return { status: 'protected', reason: state };
    if (expect !== undefined ? before !== expect : !!before) {
      return { status: 'protected', reason: expect === undefined ? 'existing_name' : 'name_changed' };
    }
    target = title;
  }

  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  if (!(await lstat(stateDir)).isDirectory()) fail('BAD_FOLDER', '状态目录不可用。');
  return withLock(join(stateDir, id + '.lock'), async () => {
    const latest = await loadRecord(recordFile, id);
    if (latest?.phase !== record?.phase || latest?.before !== record?.before || latest?.title !== record?.title) {
      return { status: 'protected', reason: 'already_processed' };
    }
    if ((await read()) !== before) return { status: 'protected', reason: 'name_changed' };
    const pendingFile = recordFile + '.pending';
    if (!record) await remember(pendingFile, { version: 1, id, before, title: target });
    // The App Server has no conditional set. Check again immediately before writing.
    let sent = false;
    try {
      if ((await read()) !== before) return { status: 'protected', reason: 'name_changed' };
      sent = true;
      await api.setName(id, target);
      if (await read() === target) {
        if (record) await rename(recordFile, recordFile + '.restored');
        else await rename(pendingFile, recordFile);
        return { status: command === 'restore' ? 'restored' : 'renamed', name: target };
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
