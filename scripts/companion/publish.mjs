import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { maxHelperBytes, signedFields } from './release.mjs';

// Only imported by the Vite build. No signing material in either client.
export function bundleHelper(contract, issued, publicKey) {
  return buildSync({
    entryPoints: [fileURLToPath(new URL('./main.mjs', import.meta.url))],
    platform: 'node',
    target: 'node22',
    format: 'esm',
    define: {
      XPECTRUM_ISSUED: String(issued),
      XPECTRUM_PUBLIC_KEY: JSON.stringify(publicKey),
      XPECTRUM_CONTRACT: JSON.stringify(gzipSync(JSON.stringify(contract)).toString('base64')),
    },
    bundle: true,
    write: false,
    banner: { js: '#!/usr/bin/env node\n// Xpectrum local companion · MIT · https://github.com/XiaoTianFan/Xpectrum' },
  }).outputFiles[0].text;
}

export function publishHelper(helper, { version, issued, secret, publicKey }) {
  const bytes = Buffer.byteLength(helper);
  if (bytes > maxHelperBytes) throw new Error('The Xpectrum companion exceeds the updater size limit.');
  const sha256 = createHash('sha256').update(helper).digest('hex');
  const receipt = { issued, version, bytes, sha256 };
  if (!issued) return receipt;
  if (!secret) throw new Error('Missing production helper signing key.');
  const key = createPrivateKey({ key: Buffer.from(secret, 'base64'), format: 'der', type: 'pkcs8' });
  if (createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64') !== publicKey)
    throw new Error('Production helper signing key does not match the pinned public key.');
  return { ...receipt, signature: sign(null, signedFields(receipt), key).toString('base64') };
}
