#!/usr/bin/env node
// MCP stdio transport. Only protocol responses belong on stdout.
import { createInterface } from 'node:readline';
import { openHost } from './agent-host.mjs';

async function serve() {
  const args = process.argv.slice(2);
  const files = [];
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] !== '--input' || !args[i + 1])
      throw Error('Usage: node scripts/xpectrum-mcp.mjs [--input /path/to/media] ...');
    files.push(args[i + 1]);
  }
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const running = new Set();
  const send = (message) => {
    if (message !== undefined) process.stdout.write(JSON.stringify(message) + '\n');
  };
  const host = openHost(files, (event) => {
    // The request and reply already signal start and completion. Only put
    // intermediate work on the pipe. A redundant final notification batched
    // with the reply can reach the MCP client after it retires the token.
    const { progress, total } = event.params;
    if (progress > 0 && progress < total) send(event);
  });
  async function reply(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    try {
      send(await (await host).rpc(message));
    } catch {
      if (message?.id !== undefined)
        send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32603, message: 'The local browser session is unavailable.' },
        });
    }
  }
  // Reading continues during renders so cancellation and status requests
  // travel in the same session, even when a large processor is running.
  input.on('line', (line) => {
    const task = reply(line);
    running.add(task);
    void task.finally(() => running.delete(task));
  });
  const closed = new Promise((resolve) => input.once('close', resolve));
  const stop = () => input.close();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    await host;
    await closed;
    await Promise.allSettled(running);
  } finally {
    input.close();
    await (await host).close();
  }
}
serve().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
