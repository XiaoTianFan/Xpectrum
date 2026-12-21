import { defaultStreaming, lossy, type Policy, type DeliveryCodec, type Streaming } from './stream';

// A tier describes one reproducible listening scenario. Unknown playback
// policies are left off. Ingest limits never become normalization targets.
// Evidence and component-level assumptions are in docs/LISTENING.md.
function tier(
  label: string,
  codec: DeliveryCodec,
  quality: number,
  rate: number,
  policy: Policy = 'off',
  target = -14,
  note = '',
) {
  const format = lossy(codec) ? { bitrate: quality } : { depth: quality as 16 | 24 | 32 };
  return { label, note, values: { codec, rate, policy, target, ...format } };
}
const cd = (policy: Policy = 'off', target = -14, codec: DeliveryCodec = 'flac') =>
  tier('CD quality', codec, 16, 44100, policy, target);
const hd = (policy: Policy = 'off', target = -14, codec: DeliveryCodec = 'flac') =>
  tier(
    'Hi-res · 192 kHz ceiling',
    codec,
    24,
    192000,
    policy,
    target,
    'Example at the top of the tier. Upsampling adds no new detail.',
  );
type Service = { name: string; note: string; tiers: ReturnType<typeof tier>[] };

export const platforms: Service[] = [
  {
    name: 'Spotify',
    note: 'Track playback. Spotify publishes the levels and quality tiers. Native app codec is a Vorbis estimate.',
    tiers: [
      tier('Very High · Normal', 'vorbis', 320, 44100, 'match'),
      tier('High · Normal', 'vorbis', 160, 44100, 'match'),
      tier('Normal quality', 'vorbis', 96, 44100, 'match'),
      tier('Very High · Quiet', 'vorbis', 320, 44100, 'match', -19),
      tier(
        'Very High · Loud',
        'vorbis',
        320,
        44100,
        'limit',
        -11,
        'Loud uses a sample limiter. The envelope approximates Spotify’s 5 ms attack and 100 ms decay.',
      ),
      tier(
        'Lossless',
        'flac',
        24,
        44100,
        'match',
        -14,
        'Published lossless maximum. Playback gain follows the Normal setting.',
      ),
      tier(
        'Web · Free',
        'aac',
        128,
        44100,
        'off',
        -14,
        'Spotify documents AAC 128 and no normalization for web playback.',
      ),
      tier(
        'Web · Premium',
        'aac',
        256,
        44100,
        'off',
        -14,
        'Spotify documents AAC 256 and no normalization for web playback.',
      ),
    ],
  },
  {
    name: 'YouTube',
    note: 'Estimated playback. The level is a down-only reference. Stable Volume and adaptive switching are excluded.',
    tiers: [
      tier('Video · Opus', 'opus', 160, 48000, 'down'),
      tier('Video · AAC', 'aac', 128, 44100, 'down'),
      tier('Low bandwidth', 'opus', 64, 48000, 'down'),
      tier(
        'Live · upload',
        'aac',
        128,
        44100,
        'off',
        -14,
        'Google’s stereo live encoder guidance. The viewer may receive a different stream.',
      ),
    ],
  },
  {
    name: 'Apple Music',
    note: 'Stereo Sound Check estimate. Apple documents AAC and ALAC quality. Spatial mixes use different processing.',
    tiers: [
      tier('High Quality', 'aac', 256, 44100, 'match', -16),
      tier('Sound Check off', 'aac', 256, 44100, 'off', -16, 'High Quality with playback normalization disabled.'),
      cd('match', -16, 'alac'),
      tier('Lossless', 'alac', 24, 48000, 'match', -16),
      hd('match', -16, 'alac'),
    ],
  },
  {
    name: 'TikTok',
    note: 'Illustrative short-video test. Playback settings vary. No verified fixed loudness target or delivery rate.',
    tiers: [tier('Short video · estimate', 'aac', 128, 48000), tier('Low data · estimate', 'aac', 64, 44100)],
  },
  {
    name: 'NetEase Cloud Music',
    note: 'Observed music tiers. Codec and rate vary by track. No verified fixed playback loudness.',
    tiers: [
      tier('Standard', 'mp3', 128, 44100),
      tier('Higher', 'mp3', 192, 44100),
      tier('HQ', 'mp3', 320, 44100),
      tier('Standard · AAC', 'aac', 128, 44100),
      tier('Lossless', 'flac', 16, 48000),
      hd(),
    ],
  },
  {
    name: 'Bilibili',
    note: 'Observed DASH tiers. AAC and sample rate are representative. No verified fixed playback loudness.',
    tiers: [
      tier('High', 'aac', 192, 48000),
      tier('Standard', 'aac', 132, 48000),
      tier('Low', 'aac', 64, 48000),
      tier('Hi-Res · example', 'flac', 24, 96000),
    ],
  },
  {
    name: 'QQ Music',
    note: 'Observed stereo formats. Lossless resolution is an example. No verified fixed playback loudness.',
    tiers: [tier('Standard', 'mp3', 128, 44100), tier('HQ', 'mp3', 320, 44100), cd()],
  },
  {
    name: 'KuGou Music',
    note: 'Observed music tiers. Lossless resolution is an example. No verified fixed playback loudness.',
    tiers: [tier('Standard', 'mp3', 128, 44100), tier('HQ', 'mp3', 320, 44100), cd()],
  },
  {
    name: 'YouTube Music',
    note: 'Published bitrate limits. The down-only level is a MeterPlugs estimate and can vary by client.',
    tiers: [
      tier('Normal · Opus', 'opus', 128, 48000, 'down', -7),
      tier('High · Opus', 'opus', 256, 48000, 'down', -7),
      tier('Low · Opus', 'opus', 48, 48000, 'down', -7),
      tier('Normal · AAC', 'aac', 128, 44100, 'down', -7),
      tier('High · AAC', 'aac', 256, 44100, 'down', -7),
      tier('Low · AAC', 'aac', 48, 44100, 'down', -7),
    ],
  },
  {
    name: 'SoundCloud',
    note: 'Published AAC tiers. No normalization assumed. The sample rate is representative.',
    tiers: [tier('Standard', 'aac', 160, 44100), tier('High Quality', 'aac', 256, 44100)],
  },
  {
    name: 'TIDAL',
    note: 'Published lossless tiers. Treats this track as a one-track album for the estimated album gain.',
    tiers: [cd('down'), hd('down'), tier('Low · AAC estimate', 'aac', 320, 44100, 'down')],
  },
  {
    name: 'Amazon Music',
    note: 'HD and Ultra HD examples with estimated down-only playback levels.',
    tiers: [tier('HD', 'flac', 16, 44100, 'down'), hd('down')],
  },
  {
    name: 'Deezer',
    note: 'Representative stereo tiers with estimated down-only playback levels.',
    tiers: [cd('down', -15), tier('High Quality', 'mp3', 320, 44100, 'down', -15), hd('down', -15)],
  },
  {
    name: 'Qobuz',
    note: 'Published stereo quality tiers. No normalization assumed.',
    tiers: [cd(), hd(), tier('MP3', 'mp3', 320, 44100)],
  },
  {
    name: 'Apple Podcasts',
    note: 'Stereo reference with Sound Check. AAC rates use the published 44.1/48 kHz guidance.',
    tiers: [tier('Stereo', 'aac', 128, 44100, 'match', -16), tier('High bitrate', 'aac', 256, 48000, 'match', -16)],
  },
  {
    name: 'Pandora',
    note: 'High quality MP3 with estimated playback gain. Lower tiers use a different AAC profile.',
    tiers: [tier('High · mobile', 'mp3', 192, 44100, 'match'), tier('MP3 · legacy', 'mp3', 128, 44100, 'match')],
  },
  {
    name: 'Bandcamp',
    note: 'Observed web preview. Purchases and the mobile app may differ. No normalization assumed.',
    tiers: [tier('Web preview', 'mp3', 128, 44100)],
  },
  {
    name: 'Instagram Reels',
    note: 'Meta’s publishing settings for stereo Reels. Later server and device processing varies.',
    tiers: [tier('Reel · upload', 'aac', 128, 48000)],
  },
  {
    name: 'Twitch',
    note: 'Example AAC source stream. OBS lists a 320 kb/s maximum. Viewer transcodes can differ.',
    tiers: [tier('Live · example', 'aac', 160, 48000), tier('Upper limit', 'aac', 320, 48000)],
  },
  {
    name: 'Vimeo',
    note: 'Vimeo’s stereo upload recommendation. Adaptive playback may use lower bitrates.',
    tiers: [tier('Stereo · upload', 'aac', 320, 48000)],
  },
  {
    name: 'Custom',
    note: 'Build an independent listening test. Source rate and float PCM let you audition gain alone.',
    tiers: [tier('Unprocessed', 'pcm', 32, 0)],
  },
];
export function streamPreset(platform: string, index = 0): Streaming {
  const tier = platforms.find((p) => p.name === platform).tiers[index];
  return { ...defaultStreaming, platform, tier: index, ...tier.values };
}
