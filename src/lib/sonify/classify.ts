import type { Medium } from './model';

// Keep the native chooser unfiltered (iOS Files can gray out otherwise
// readable recordings). A normal video open still extracts the soundtrack.
export function medium(file: Pick<File, 'type' | 'name'>): Medium | undefined {
  // Files providers may send text/plain (or no type) for audio. These
  // belong to the signature-aware audio importer, even on a bad MIME hint.
  if (
    /\.(wav|wave|bwf|rf64|aiff?|aifc|mp[23]|flac|aac|m4a|alac|caf|opus|ogg|oga|weba|wma|midi?|xpectrum)$/i.test(
      file.name,
    )
  )
    return;
  if (
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|jfif|webp|bmp|gif|avif|heic|heif|tiff?|svg)$/i.test(file.name)
  )
    return 'image';
  if (
    file.type.startsWith('video/') ||
    /\.(mp4|m4v|mov|qt|avi|mkv|ogv|webm|mts|m2ts|ts|3gp[p2]?|3g2)$/i.test(file.name)
  )
    return 'video';
  if (
    /\.(txt|md|markdown|log|csv|tsv|json|srt|vtt|lrc)$/i.test(file.name) ||
    /^(text\/(plain|markdown|csv|vtt|tab-separated-values)|application\/json)(;|$)/i.test(file.type)
  )
    return 'text';
}
