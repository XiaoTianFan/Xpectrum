import { randomBytes, timingSafeEqual, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';

export const secret = (length = 32) => randomBytes(length).toString('base64url');
export function check(value, message, code = 'INVALID_ARGUMENT', status = 400) {
  if (!value) throw Object.assign(new Error(message), { code, status });
}
export function authorized(req, token) {
  if (!token) return false;
  const expected = Buffer.from('Bearer ' + token);
  const actual = Buffer.from(req.headers.authorization ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export function json(res, body, status = 200) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
export async function readJson(req, limit = 40 * 1024 * 1024) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    check(length <= limit, 'Request too large.', 'TOO_LARGE', 413);
    chunks.push(chunk);
  }
  if (!length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    check(false, 'Invalid JSON body.');
  }
}

// The editor initiates all traffic. Only a user who pasted a one-time code
// can grant access, and only the initiating tab receives the fresh session key.
// This endpoint offers no caller API: only the stdio client (or explicitly
// enabled local HTTP client) supplies commands.
export function makeLink({ origin, notify }) {
  let address,
    code,
    expires = 0,
    session,
    waiter,
    polled = 0,
    used = 0;
  const queue = [];
  const pending = new Map();
  function flush() {
    if (!waiter || !queue.length) return;
    const send = waiter;
    waiter = null;
    send(queue.shift());
  }
  function disconnect() {
    session = null;
    code = null;
    queue.length = 0;
    waiter?.({ closed: true });
    waiter = null;
    for (const job of pending.values())
      job.reject(Object.assign(Error('Tab disconnected. Check the editor before retrying.'), { code: 'DISCONNECTED' }));
    pending.clear();
  }
  function cleanup() {
    const now = Date.now();
    if (code && now >= expires) code = null;
    if (session && (now - polled > 60000 || (!pending.size && now - used > 1800000))) disconnect();
  }
  const timer = setInterval(cleanup, 10000).unref();
  const status = () => {
    cleanup();
    if (session) return { connected: session.ready, ...(session.ready ? {} : { preparing: true }), ...session.info };
    if (code)
      return {
        connected: false,
        pairingCode: 'XPT-' + address + '-' + code,
        expiresAt: new Date(expires).toISOString(),
        instructions:
          'Give this single-use code to the user. In their existing Xpectrum tab choose Agent, paste it and connect. Do not reload the tab.',
      };
    return { connected: false };
  };
  return {
    start(port, secure) {
      address = (secure ? 'S-' : '') + port;
    },
    pair(action = 'connect') {
      check(['connect', 'status', 'disconnect'].includes(action), 'Choose connect, status or disconnect.');
      cleanup();
      if (action === 'disconnect') disconnect();
      if (action === 'connect' && !session && !code) {
        code = secret(16);
        expires = Date.now() + 300000;
      }
      return status();
    },
    close() {
      clearInterval(timer);
      disconnect();
    },
    rpc(message) {
      cleanup();
      check(
        session,
        'No editor connected. Call xpectrum_pair and ask the user to pair their existing tab.',
        'NOT_CONNECTED',
        409,
      );
      check(session.ready, 'Waiting for the editor to finish preparing. Check connection status.', 'BUSY', 409);
      check(pending.size < 32 && queue.length < 64, 'Too many pending requests.', 'BUSY', 409);
      used = Date.now();
      const uid = randomUUID();
      queue.push({ uid, message });
      if (message.id === undefined) {
        flush();
        return;
      }
      return new Promise((resolve, reject) => {
        pending.set(uid, { id: message.id, resolve, reject });
        flush();
      });
    },
    async handle(req, res) {
      check(req.headers.origin === origin, 'Wrong editor origin.', 'FORBIDDEN', 403);
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Private-Network': 'true',
          'Access-Control-Max-Age': '600',
        });
        res.end();
        return;
      }
      check(req.method === 'POST', 'Use POST.');
      const action = req.url.slice('/bridge/'.length);
      cleanup();
      const credential = action === 'pair' ? code : session?.key;
      const valid = () => authorized(req, credential) && credential === (action === 'pair' ? code : session?.key);
      check(valid(), 'Code expired, incorrect or already used. Request a new code.', 'FORBIDDEN', 403);
      const body = await readJson(req, action === 'reply' ? undefined : 8192);
      cleanup();
      check(valid(), 'Pairing has ended.', 'FORBIDDEN', 403);
      if (action === 'pair') {
        const { access, media, build, protocol } = body;
        check(
          protocol === 1 &&
            ['inspect', 'preview', 'edit'].includes(access) &&
            typeof media === 'boolean' &&
            /^[0-9a-f]{16}$/.test(build),
          'Update the helper and editor before connecting.',
        );
        code = null;
        used = Date.now();
        polled = used + 120000;
        session = { key: secret(), ready: false, info: { access, media, build } };
        json(res, { key: session.key, protocol: 1 });
        return;
      }
      if (action === 'ready') {
        if (typeof body.apiVersion === 'string' && /^\d+\.\d+\.\d+$/.test(body.apiVersion))
          session.info.apiVersion = body.apiVersion;
        session.info.available = body.available;
        session.info.restricted = body.restricted;
        session.ready = true;
        polled = Date.now();
        json(res, {});
        return;
      }
      if (action === 'wait') {
        check(!waiter, 'Another receiver is connected.', 'BUSY', 409);
        polled = Date.now();
        const send = (data) => {
          clearTimeout(timeout);
          json(res, data);
        };
        const timeout = setTimeout(() => {
          if (waiter === send) {
            waiter = null;
            send({});
          }
        }, 15000);
        waiter = send;
        res.on('close', () => {
          clearTimeout(timeout);
          if (waiter === send) waiter = null;
        });
        flush();
        return;
      }
      if (action === 'end') {
        disconnect();
        json(res, {});
        return;
      }
      const job = pending.get(body.uid);
      check(job, 'Unknown command.', 'NOT_FOUND', 404);
      if (action === 'progress') {
        check(body.event?.method === 'notifications/progress', 'Invalid progress event.');
        notify(body.event);
      } else {
        check(action === 'reply' && body.reply?.id === job.id && body.reply.jsonrpc === '2.0', 'Invalid reply.');
        pending.delete(body.uid);
        used = Date.now();
        job.resolve(body.reply);
      }
      json(res, {});
    },
  };
}

// Browser pairing and the optional non-browser REST API have distinct
// credentials, routes and origin checks. No wildcard CORS, cookies or bind host.
export async function loopback(link, api, tls) {
  const token = api ? secret() : null;
  let host;
  const scheme = tls ? 'https://' : 'http://';
  async function handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      check(req.headers.host === host, 'Invalid host.', 'FORBIDDEN', 403);
      if (link && req.url.startsWith('/bridge/')) {
        await link.handle(req, res);
        return;
      }
      check(
        api && !('origin' in req.headers) && !req.headers['sec-fetch-site'] && authorized(req, token),
        'Local client authorization required.',
        'FORBIDDEN',
        403,
      );
      await api(req, res, scheme + host);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      json(res, { error: { code: error.code ?? 'PROCESSING_FAILED', message: error.message } }, error.status ?? 400);
    }
  }
  const server = tls ? createSecureServer(tls, handle) : createServer(handle);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  host = '127.0.0.1:' + port;
  link?.start(port, !!tls);
  return {
    url: scheme + host,
    token,
    close() {
      link?.close();
      server.close();
      server.closeAllConnections();
    },
  };
}
