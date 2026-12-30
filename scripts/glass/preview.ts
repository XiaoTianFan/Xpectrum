import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Project } from '../../src/lib/console/model.ts';

// Carry the editable movement names and positions into players with ID3
// chapter support. The cover lives in the ID3 tag. A single audio stream
// keeps the tails between movements intact. Use constant-size frames so
// HTTP byte seeks stay close to the short lead-in on each variation.
export function listeningCopy(path: string, title: string, markers: Project['markers'], end: number) {
  const escape = (value: string) => value.replace(/[\\=;#\n]/g, '\\$&');
  const chapters = markers.map((marker, i) =>
    [
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      'START=' + Math.round(marker.time * 1000),
      'END=' + Math.round((markers[i + 1]?.time ?? end) * 1000),
      'title=' + escape(marker.name),
    ].join('\n'),
  );
  const input = [';FFMETADATA1', 'title=' + escape(title), 'album=Xpectrum', ...chapters, ''].join('\n');
  execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-i',
      path + '.wav',
      '-f',
      'ffmetadata',
      '-i',
      'pipe:0',
      '-i',
      fileURLToPath(new URL('../../public/demo/Sleeve.jpg', import.meta.url)),
      '-map',
      '0:a',
      '-map',
      '2:v:0',
      '-c:v',
      'copy',
      '-disposition:v:0',
      'attached_pic',
      '-metadata:s:v',
      'title=' + title,
      '-metadata:s:v',
      'comment=Cover (front)',
      '-map_metadata',
      '1',
      '-map_chapters',
      '1',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '224k',
      '-id3v2_version',
      '3',
      path + '.mp3',
    ],
    { input },
  );
}
