import { join } from 'node:path';
import { autoCommand, rootEvent, validStart } from './src/startup.mjs';

const root = import.meta.dirname;
const script = join(root, 'rename.mjs');

// Treat both the command and its output as untrusted data. Never execute either.
export function proposal(event) {
  const cmd = event?.tool_input?.command;
  if (event?.hook_event_name !== 'PostToolUse' || event.tool_name !== 'Bash' || event.tool_target_is_remote ||
      typeof cmd !== 'string' || !cmd.includes(' auto --start ') ||
      typeof event.tool_response !== 'string' || !rootEvent(event)) return null;
  try {
    const result = JSON.parse(event.tool_response);
    if (result?.status !== 'proposed' ||
        !validStart(result.start, event.session_id, event.cwd)) return null;
    const literal = /^'((?:[^'\r\n]|'')+)' \| node /.exec(cmd.trim());
    if (!literal) return null;
    const json = literal[1].replaceAll("''", "'");
    if (cmd.trim() !== autoCommand(script, result.start, json) ||
        JSON.stringify(JSON.parse(json)) !== JSON.stringify(result.input)) return null;
    return { start: result.start, input: result.input };
  } catch {
    return null;
  }
}

async function readEvent() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 65536) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return null; }
}

async function write(event, { start, input }, executable) {
  const { configuredTitle, localContext, runAction } = await import('./src/threadmark.mjs');
  const { withAppServer } = await import('./src/app-server.mjs');
  const context = localContext(event.session_id, event.cwd, executable, process.env);
  const name = await configuredTitle(input, context.cwd, { automatic: true });
  if (!name.title || name.project === '项目简称' || name.topic === '任务主题') return;
  return withAppServer(context.executable, api =>
    runAction(api, context, join(root, '.state'), { command: 'auto', title: name.title, start, proposal: input }));
}

if (import.meta.main) {
  try {
    const event = await readEvent();
    const job = proposal(event);
    if (job) await write(event, job, process.argv[2]);
    console.log('{}');
  } catch (err) {
    // Non-blocking hook diagnostics never include a command, title or RPC payload.
    const code = /^(?:APP_SERVER_\w+|BUSY|UNVERIFIED|THREAD_MISMATCH|CONFIG|INPUT|NO_CLI|NO_HOME|BAD_RECORD|BAD_FOLDER)$/.test(err.code)
      ? err.code : 'LOCAL_ERROR';
    console.error('Threadmark ' + code);
    process.exitCode = 1;
  }
}
