import { wav } from './agent-fixtures.mjs';

function chunk(type, ...parts) {
  const data = Buffer.concat(parts.map((part) => (typeof part === 'string' ? Buffer.from(part) : part)));
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length & 1)]);
}

function movie(name, frames, silent = false) {
  const picture = Buffer.alloc(56);
  picture.write('vidsMJPG');
  picture.writeUInt32LE(1, 20);
  picture.writeUInt32LE(2, 24);
  const audio = wav(3);
  const alternate = wav(3, 0.2);
  const stream = chunk('LIST', 'strl', chunk('strh', 'auds', Buffer.alloc(52)), chunk('strf', audio.subarray(20, 36)));
  const header = chunk('LIST', 'hdrl', chunk('LIST', 'strl', chunk('strh', picture)), ...(silent ? [] : [stream, stream]));
  const images = [...frames, ...frames].map((frame) => chunk('00dc', frame));
  const body = chunk(
    'LIST',
    'movi',
    ...images,
    ...(silent ? [] : [chunk('01wb', audio.subarray(44)), chunk('02wb', alternate.subarray(44))]),
  );
  return { name: name + '.avi', mimeType: 'video/x-msvideo', buffer: chunk('RIFF', 'AVI ', header, body) };
}

export async function filmFixtures(page) {
  const jpegs = await page.evaluate(() =>
    ['#f00', '#0f0', '#00f'].map((color) => {
      const canvas = document.createElement('canvas');
      canvas.width = 96;
      canvas.height = 54;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 96, 54);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    }),
  );
  const frames = jpegs.map((frame) => Buffer.from(frame, 'base64'));
  const one = movie('Camera A', frames);
  const two = movie('Camera B', frames.slice().reverse());
  return { one, two, silent: movie('Silent', frames, true) };
}
