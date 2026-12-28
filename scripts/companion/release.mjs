// The trust anchor ships with the original download. Never take a key, URL,
// command or installation path from an update response.
export const releaseKey = 'MCowBQYDK2VwAyEAI4VLXWO1haSgxRPvuhOVFHagcHBxz3/sVI4hh9MKF5Q=';
export const releaseOrigin = 'https://xpectrum.xiaotianfanx.com';
export const releasePath = '/agent/release.json';
export const helperPath = '/agent/xpectrum.mjs';
export const maxHelperBytes = 2 * 1024 * 1024;

export function signedFields({ issued, version, bytes, sha256 }) {
  return Buffer.from(
    JSON.stringify(['Xpectrum companion v1', releaseOrigin + helperPath, issued, version, bytes, sha256]),
  );
}
