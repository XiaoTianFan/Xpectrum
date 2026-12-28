import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { releaseKey, releaseOrigin, releasePath, helperPath } from './companion/release.mjs';
import { bundleHelper, publishHelper } from './companion/publish.mjs';
import { resolveRelease } from './companion/update.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const signing = {
  publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  secret: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
  version: '1.2.1',
};
const base = 1796371200000;
const body = 'export async function runCompanion() { console.log("upgraded") }';
const receipt = publishHelper(body, { ...signing, issued: base + 1 });
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'xpectrum-update-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

function server(manifest = receipt, helper = body) {
  const urls = [];
  const request = async (url, init) => {
    urls.push(url);
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.body, undefined);
    assert.equal(init.headers, undefined);
    if (url === releaseOrigin + releasePath) return Response.json(manifest);
    if (url === releaseOrigin + helperPath) return new Response(helper);
    throw Error('Unexpected URL');
  };
  return { request, urls };
}

test('production signatures fail closed, development builds have no key', () => {
  assert.throws(() => publishHelper(body, { issued: base, version: '1.0.0' }), /Missing/);
  assert.throws(() => publishHelper(body, { ...signing, publicKey: releaseKey, issued: base }), /pinned/);
  assert.equal(publishHelper(body, { ...signing, issued: 0 }).signature, undefined);
});

test('upgrades once, rechecks on launch, revalidates offline and never downgrades', async (t) => {
  const dir = await scratch(t);
  const web = server();
  const opts = { ...web, dir, key: signing.publicKey };
  const update = await resolveRelease(base, opts);
  assert.equal(update.source, 'update');
  assert.equal(update.persisted, true);
  assert.equal(update.bytes.toString(), body);
  assert.equal((await resolveRelease(base, opts)).source, 'cache');
  assert.deepEqual(web.urls, [releaseOrigin + releasePath, releaseOrigin + helperPath, releaseOrigin + releasePath]);
  const old = server(publishHelper(body, { ...signing, issued: base - 1 }));
  assert.equal((await resolveRelease(base, { ...opts, ...old })).source, 'cache');
  assert.equal(old.urls.length, 1);
  assert.equal((await resolveRelease(base + 2, opts)).source, 'bundled');
  const offline = {
    ...opts,
    request: async () => {
      throw Error('offline');
    },
  };
  const cached = await resolveRelease(base, offline);
  assert.equal(cached.bytes.toString(), body);
  assert.equal(cached.checked, false);
  const file = join(dir, String(base + 1) + '.json');
  await writeFile(file, JSON.stringify({ receipt, body: Buffer.from(body.toUpperCase()).toString('base64') }));
  assert.equal((await resolveRelease(base, offline)).source, 'bundled');
  assert.equal((await resolveRelease(base, opts)).source, 'update');
});

test('rejects untrusted keys, forged, oversized, partial and inconsistent downloads before use', async (t) => {
  const dir = await scratch(t);
  for (const probe of [
    server({ ...receipt, issued: base + 2 }),
    server({ ...receipt, version: '1.0.1' }),
    server({ ...receipt, signature: undefined }),
    server({ ...receipt, extra: 'z'.repeat(4200) }),
    server(receipt, body.slice(1)),
    server(receipt, body.toUpperCase()),
    server(receipt, body + 'garbage'),
    { ...server(), key: releaseKey },
    { request: async () => new Response('', { status: 302, headers: { location: 'https://example.test' } }) },
    {
      request: async (_, { signal }) =>
        new Promise((_, reject) => {
          const timer = setTimeout(() => reject(Error('late')), 500);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason);
          });
        }),
      timeout: 20,
    },
  ]) {
    const release = await resolveRelease(base, { dir, key: signing.publicKey, ...probe });
    assert.equal(release.source, 'bundled');
    assert.equal(release.checked, false);
    assert.equal(release.bytes, undefined);
  }
  assert.deepEqual(await readdir(dir), []);
});

test('simultaneous launches retain the newest valid copy and tolerate read-only storage', async (t) => {
  const dir = await scratch(t);
  const load = (n) =>
    resolveRelease(base, {
      dir,
      key: signing.publicKey,
      ...server(publishHelper(body, { ...signing, issued: base + n })),
    });
  const results = await Promise.all([load(1), load(2), load(3), load(1)]);
  assert.ok(results.every((r) => r.persisted || r.source === 'cache'));
  const local = await load(1);
  assert.equal(local.receipt.issued, base + 3);
  assert.equal(local.source, 'cache');
  const file = join(dir, 'file');
  await writeFile(file, 'read-only');
  const update = await resolveRelease(base, { dir: file, key: signing.publicKey, ...server() });
  assert.equal(update.persisted, false);
  assert.equal(update.source, 'update');
  assert.equal(await readFile(file, 'utf8'), 'read-only');
});

test('a previous standalone launcher runs the signed bundle exactly once with clean MCP output', async (t) => {
  const dir = await scratch(t);
  // A test-only key and local fetch fixture. No CLI option can change the
  // production trust anchor or download origin.
  const make = (version, at) => bundleHelper({ version, instructions: 'test', tools: [] }, at, signing.publicKey);
  const launcher = make('1.2.0', base);
  const next = make('1.2.1', base + 1);
  assert.ok(!launcher.includes(signing.secret));
  const proof = publishHelper(next, { ...signing, issued: base + 1 });
  await writeFile(join(dir, 'portable.mjs'), launcher);
  await writeFile(
    join(dir, 'network.mjs'),
    `
    import { readFile } from 'node:fs/promises';
    globalThis.fetch = async url => {
      if (process.env.OFFLINE) throw Error("offline");
      return url.endsWith('/release.json') ? Response.json(${JSON.stringify(proof)}) :
        new Response(await readFile('next.mjs'));
    };
  `,
  );
  await writeFile(join(dir, 'next.mjs'), next);
  const run = (args, extra = {}) => {
    const output = spawnSync(process.execPath, ['--import', './network.mjs', 'portable.mjs', ...args], {
      input: '{"jsonrpc":"2.0","method":"initialize","id":1}\n',
      cwd: dir,
      env: { ...process.env, XDG_CACHE_HOME: dir, XPECTRUM_DEV_ORIGIN: '', XPECTRUM_NO_UPDATE: '', ...extra },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(output.status, 0, output.stderr.slice(-480));
    assert.equal(output.stderr, '');
    return JSON.parse(output.stdout);
  };
  assert.equal(run(['--pair']).result.serverInfo.version, '1.2.1');
  assert.equal(run(['--version'], { OFFLINE: '1' }).source, 'cache');
  assert.equal(run(['--pair'], { OFFLINE: '1' }).result.serverInfo.version, '1.2.1');
  assert.equal(run(['--pair', '--no-update']).result.serverInfo.version, '1.2.0');
  assert.equal(run(['--version'], { XPECTRUM_NO_UPDATE: '1' }).updateCheck, 'disabled');
  assert.equal(await readFile(join(dir, 'portable.mjs'), 'utf8'), launcher);
});
