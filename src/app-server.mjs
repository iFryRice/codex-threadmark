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

// Project plain preview text to the Windows desktop's 60 UTF-16 unit title.
// Compare to the stored name verbatim. Never normalize the stored side.
export function placeholderFromPreview(preview) {
  if (typeof preview !== 'string' || !preview.isWellFormed()) return null;
  const line = preview.trim().replace(/\s+/gu, ' ');
  if (!line || /[|｜¦∣│\p{Cc}\p{Cf}]/u.test(line)) return null;
  if (line.length <= 60) return line;
  const prefix = line.slice(0, 59);
  const end = prefix.isWellFormed() ? prefix : prefix.slice(0, -1);
  return end.trimEnd() + '…';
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
        if (project !== undefined) metadata.projectEvidence = projectEvidence(preview, project);
        // Keep the derived value in memory only, outside JSON and object spreads.
        Object.defineProperty(metadata, 'placeholder', {
          value: placeholderFromPreview(preview), enumerable: false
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
