import { createHash, randomUUID, verify } from 'node:crypto';
import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { helperPath, maxHelperBytes, releaseOrigin, releasePath, signedFields } from './release.mjs';

function cacheDirectory() {
  const base = process.env.XDG_CACHE_HOME || (process.platform === 'win32' && process.env.LOCALAPPDATA);
  return join(base && isAbsolute(base) ? base : join(homedir(), '.cache'), 'xpectrum', 'helper-v1');
}

function authenticate(receipt, key) {
  const { issued, version, bytes, sha256, signature } = receipt;
  if (
    !Number.isSafeInteger(issued) ||
    issued < 1e12 ||
    issued >= 1e13 ||
    typeof version !== 'string' ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > maxHelperBytes ||
    typeof sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    typeof signature !== 'string' ||
    signature.length !== 88 ||
    !verify(
      null,
      signedFields(receipt),
      { key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' },
      Buffer.from(signature, 'base64'),
    )
  )
    throw Error('Unverified helper release.');
}

function verifyBytes(receipt, bytes) {
  if (receipt.bytes !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== receipt.sha256)
    throw Error('Incomplete or mismatched helper.');
}

async function download(request, path, limit, signal) {
  const response = await request(releaseOrigin + path, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
  });
  if (response.status !== 200 || response.redirected || !response.body) {
    await response.body?.cancel();
    throw Error('Cannot reach release.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error('Oversized update.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

// Versioned entries avoid two simultaneous agent launches overwriting a
// newer release. A crash during a write leaves all earlier versions intact.
async function entries(dir) {
  const info = await lstat(dir);
  if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o022)))
    throw Error('Unsafe helper cache.');
  return (await readdir(dir))
    .filter((n) => /^\d{13}\.json$/.test(n))
    .sort()
    .reverse();
}

async function cached(dir, key, installed) {
  for (const name of (await entries(dir)).slice(0, 6)) {
    if (Number(name.slice(0, -5)) <= installed) break;
    try {
      const path = join(dir, name);
      const info = await lstat(path);
      if (!info.isFile() || info.size > maxHelperBytes * 1.4 + 4096) continue;
      const { receipt, body } = JSON.parse(await readFile(path, 'utf8'));
      authenticate(receipt, key);
      if (name !== receipt.issued + '.json' || typeof body !== 'string') continue;
      const bytes = Buffer.from(body, 'base64');
      verifyBytes(receipt, bytes);
      return { receipt, bytes, source: 'cache' };
    } catch {
      // Damaged or unsigned files must never become executable.
    }
  }
}

async function save(dir, receipt, bytes) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const previous = await entries(dir);
  const tmp = join(dir, randomUUID() + '.tmp');
  try {
    const data = JSON.stringify({ receipt, body: bytes.toString('base64') });
    await writeFile(tmp, data, { mode: 0o600, flag: 'wx', flush: true });
    await rename(tmp, join(dir, receipt.issued + '.json'));
  } finally {
    await rm(tmp, { force: true });
  }
  // Retain one previous copy. Never delete an entry from a newer deployment.
  for (const name of previous.filter((n) => n < receipt.issued + '.json').slice(1))
    await rm(join(dir, name), { force: true }).catch(() => {});
}

// All networking is finished before any pairing, browser or file access.
// Dependency injection here is for tests. The distributed CLI supplies only
// its pinned public key and the minimum acceptable release timestamp.
export async function resolveRelease(installed, { request = fetch, key, dir = cacheDirectory(), timeout = 2500 } = {}) {
  const local = await cached(dir, key, installed).catch(() => undefined);
  const fallback = local ?? { receipt: { issued: installed }, source: 'bundled' };
  try {
    const signal = AbortSignal.timeout(timeout);
    const receipt = JSON.parse((await download(request, releasePath, 4096, signal)).toString());
    authenticate(receipt, key);
    if (receipt.issued <= fallback.receipt.issued) return { ...fallback, checked: true };
    const bytes = await download(request, helperPath, receipt.bytes, signal);
    verifyBytes(receipt, bytes);
    const persisted = await save(dir, receipt, bytes).then(
      () => true,
      () => false,
    );
    return { receipt, bytes, source: 'update', checked: true, persisted };
  } catch {
    return { ...fallback, checked: false };
  }
}
