import { join } from 'node:path';
import { onStart } from './src/startup.mjs';

// Keep the synchronous startup hook local and bounded. It never starts an App Server.
async function handle() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    if ((size += chunk.length) > 65536) return {};
    chunks.push(chunk);
  }
  const event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return onStart(event, join(import.meta.dirname, 'rename.mjs'));
}

try {
  console.log(JSON.stringify(await handle()));
} catch {
  console.log('{}');
}
