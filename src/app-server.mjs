import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import pkg from '../package.json' with { type: 'json' };
import { projectEvidence } from './naming.mjs';

function failure(type, message) {
  return Object.assign(new Error(message), { code: 'APP_SERVER_' + type });
}

function invalidResponse() {
  return failure('PROTOCOL', 'App Server 返回了无效的协议消息。');
}

// The desktop displays a leading thread link as its label. Never resolve the
// link or use its ID as the target of an RPC.
const threadLink = /^\[([^\[\]]+)\]\(codex:\/\/threads\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\)\s+(\S[\s\S]*)$/u;
const protectedText = /[|｜¦∣│\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

function leadingReference(preview) {
  if (typeof preview !== 'string' || !preview.isWellFormed()) return null;
  const match = threadLink.exec(preview.trim());
  if (!match) return null;
  const [, label, request] = match;
  const fields = label.split(' | ');
  if (fields.length !== 2 || label !== label.replace(/\s+/gu, ' ') ||
      fields.some(s => !s || s.trim() !== s || protectedText.test(s)) ||
      /codex:\/\/threads\//iu.test(request)) return null;
  return { label, project: fields[0], request };
}

// Match the desktop's 60 UTF-16 unit limit without normalizing the stored name.
function desktopTitle(line) {
  if (line.length <= 60) return line;
  const prefix = line.slice(0, 59);
  const end = prefix.isWellFormed() ? prefix : prefix.slice(0, -1);
  return end.trimEnd() + '…';
}

export function placeholderFromPreview(preview, reference = leadingReference(preview)) {
  if (typeof preview !== 'string' || !preview.isWellFormed()) return null;
  const text = (reference?.request ?? preview).trim().replace(/\s+/gu, ' ');
  if (!text || protectedText.test(text)) return null;
  if (!reference) return desktopTitle(text);
  const prefix = reference.label + ' ';
  const title = desktopTitle(prefix + text);
  // A truncated link label alone cannot prove that this is a new request.
  return title.startsWith(prefix) && title.length > prefix.length ? title : null;
}

/** One short-lived JSONL connection. A timed-out mutation is never retried. */
export async function withAppServer(executable, callback, options = {}) {
  const { timeoutMs = 15000, spawnProcess = spawn } = options;
  if (typeof executable !== 'string' || !isAbsolute(executable) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647 ||
      typeof callback !== 'function') {
    throw failure('ARGUMENT', 'App Server 需要绝对程序路径、有效超时及回调。');
  }

  const launchError = () => failure('SPAWN', '无法启动本机 Codex App Server。');
  let child;
  try {
    child = spawnProcess(executable, ['app-server', '--stdio'], {
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
  } catch {
    throw launchError();
  }

  const pending = new Map();
  let serial = 0;
  let terminal;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  function stop(error) {
    terminal ??= error;
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(terminal);
    }
    pending.clear();
  }

  const disconnect = () => stop(failure('CLOSED', 'App Server 连接已关闭。'));
  const transportError = () => stop(failure('TRANSPORT', 'App Server 通信失败。'));
  const closed = new Promise(resolve => child.once('close', resolve));
  child.on('error', () => stop(launchError()));
  child.stdin.on('error', transportError);
  lines.on('error', transportError);
  lines.on('close', disconnect);
  lines.on('line', line => {
    if (terminal || !line.trim()) return;
    // Never include raw response frames, stderr or request fields in errors.
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      stop(invalidResponse());
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      stop(invalidResponse());
      return;
    }
    // Notifications and server-initiated requests are not RPC responses.
    if (Object.hasOwn(msg, 'method')) return;
    const request = pending.get(msg.id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(msg.id);
    if (msg.error) {
      request.reject(failure('RPC', 'App Server 调用失败（' + request.method + '）。'));
    } else if (!Object.hasOwn(msg, 'result')) {
      request.reject(invalidResponse());
    } else {
      request.resolve(msg.result);
    }
  });

  function send(message) {
    try {
      child.stdin.write(JSON.stringify(message) + '\n');
    } catch {
      transportError();
    }
  }

  function rpc(method, params) {
    if (terminal) return Promise.reject(terminal);
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        stop(failure('TIMEOUT', 'App Server 调用超时（' + method + '）。请先回读再决定是否重试。'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, method });
      send({ id, method, params });
    });
  }

  try {
    await rpc('initialize', { clientInfo: { name: 'codex_threadmark', version: pkg.version } });
    if (terminal) throw terminal;
    send({ method: 'initialized', params: {} });
    return await callback({
      async readThread(threadId, project) {
        const result = await rpc('thread/read', { threadId, includeTurns: false });
        if (!result?.thread || typeof result.thread !== 'object' ||
            Array.isArray(result.thread) || !Array.isArray(result.thread.turns) ||
            result.thread.turns.length) {
          throw invalidResponse();
        }
        const { preview, ...metadata } = result.thread;
        const reference = leadingReference(preview);
        if (project !== undefined) {
          // Never count the old topic or link target as evidence for a new project.
          metadata.projectEvidence = projectEvidence(reference?.request ?? preview, project, reference?.project);
        }
        // Keep the derived value in memory only, outside JSON and object spreads.
        Object.defineProperty(metadata, 'placeholder', {
          value: placeholderFromPreview(preview, reference), enumerable: false
        });
        return metadata;
      },
      async setName(threadId, name) {
        await rpc('thread/name/set', { threadId, name });
        return {};
      },
    });
  } finally {
    disconnect();
    child.stdin.end();
    // Give this child a chance to exit cleanly, then bound cleanup time.
    const kill = setTimeout(() => child.kill('SIGKILL'), 1000);
    let deadline;
    const cutoff = new Promise(resolve => {
      deadline = setTimeout(() => {
        child.stdin.destroy();
        child.stdout.destroy();
        child.unref();
        resolve();
      }, 2000);
    });
    await Promise.race([closed, cutoff]);
    clearTimeout(kill);
    clearTimeout(deadline);
    lines.close();
  }
}
