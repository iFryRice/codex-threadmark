import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';

function failure(type, message) {
  return Object.assign(new Error(message), { code: 'APP_SERVER_' + type });
}

function invalidResponse() {
  return failure('PROTOCOL', 'App Server 返回了无效的协议消息。');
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
    await rpc('initialize', { clientInfo: { name: 'codex_threadmark', version: '1.0.0' } });
    if (terminal) throw terminal;
    send({ method: 'initialized', params: {} });
    return await callback({
      async readThread(threadId) {
        const result = await rpc('thread/read', { threadId, includeTurns: false });
        if (!result?.thread || typeof result.thread !== 'object' ||
            Array.isArray(result.thread) || !Array.isArray(result.thread.turns) ||
            result.thread.turns.length) {
          throw invalidResponse();
        }
        const { preview, ...metadata } = result.thread;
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
