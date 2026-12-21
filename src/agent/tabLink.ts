import { update, record, type Grant } from './linkState';
import type { Message } from './tabAccess';

interface Packet {
  uid?: string;
  message?: Message;
  key?: string;
  protocol?: number;
  closed?: boolean;
  error?: { message: string };
}
let active: { stop: () => void } | undefined;
const networkError = 'Cannot reach the helper. Run it on this computer, allow local network access and check the code.';

export function disconnect() {
  active?.stop();
}

// No discovery scan or URL from an agent. The user initiates a connection to
// a literal loopback IP and supplies a short-lived random capability. There
// are no tokens in URLs, history, browser storage or requests to the host.
export function connect(input: string, grant: Grant) {
  if (active) return;
  const parts = /^XPT-(\d{4,5})-([\w-]{22})$/.exec(input.trim());
  if (!parts || +parts[1] < 1024 || +parts[1] > 65535) {
    update({ error: 'Paste the entire pairing code, starting with XPT-.' });
    return;
  }
  if (!window.xpectrum) {
    update({ error: 'Pairing requires a top-level Xpectrum tab.' });
    return;
  }
  const url = 'http://127.0.0.1:' + Number(parts[1]) + '/bridge/';
  const controller = new AbortController();
  const { signal } = controller;
  let key: string | undefined;
  async function post(path: string, body: object = {}, auth = key): Promise<Packet> {
    const end = path === 'end';
    const response = await fetch(url + path, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      mode: 'cors',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth },
      body: JSON.stringify(body),
      keepalive: end,
      signal: end ? AbortSignal.timeout(3000) : AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    });
    const packet = (await response.json()) as Packet;
    if (!response.ok) throw Error(packet.error?.message ?? 'The local connection ended.');
    return packet;
  }
  function stop(error?: string) {
    if (signal.aborted) return;
    controller.abort();
    window.removeEventListener('pagehide', leave);
    active = undefined;
    if (key) void post('end').catch(() => {});
    update({ phase: 'idle', task: undefined, grant: undefined, error });
  }
  const leave = () => stop();
  const fail = (e: unknown) => stop(e instanceof Error && !(e instanceof TypeError) ? e.message : networkError);
  active = { stop: leave };
  window.addEventListener('pagehide', leave);
  update({ grant, phase: 'connecting', error: undefined, activity: [] });
  async function start(secret: string) {
    const build = document.querySelector<HTMLMetaElement>('meta[name=xpectrum-build]')?.content ?? '0000000000000000';
    const response = await post('pair', { ...grant, build, protocol: 1 }, secret);
    signal.throwIfAborted();
    if (!response.key || response.protocol !== 1) throw Error('Download the current Xpectrum helper and pair again.');
    key = response.key;
    update({ phase: 'preparing' });
    const [{ tabAccess, capabilities }] = await Promise.all([import('./tabAccess'), window.xpectrum.ready]);
    signal.throwIfAborted();
    const handle = tabAccess(grant, signal);
    await post('ready', capabilities(grant));
    signal.throwIfAborted();
    update({ phase: 'connected' });
    record('Connected');
    async function process(uid: string, m: Message) {
      let sent = Promise.resolve();
      const reply = await handle(m, (event) => {
        sent = sent
          .then(async () => {
            if (!signal.aborted) await post('progress', { uid, event });
          })
          .catch(fail);
      });
      await sent;
      if (reply && !signal.aborted) await post('reply', { uid, reply });
    }
    // Poll independently of renders so status and cancellation stay responsive.
    // A lost response is never retried: the edit may already have committed.
    while (!signal.aborted) {
      const packet = await post('wait');
      if (signal.aborted) return;
      if (packet.closed) {
        stop('The agent ended this session.');
        return;
      }
      if (packet.uid && packet.message) void process(packet.uid, packet.message).catch(fail);
    }
  }
  void start(parts[2]).catch(fail);
}
