// SPDX-License-Identifier: LGPL-2.1-or-later
// One reactor per render. Only the encoder's own packets reach its decoder.
// The host copies bounded planar PCM blocks, so no container, filesystem,
// compressed recording or track-sized WASM allocation is needed.
#include <stdint.h>
#include <string.h>

#define API(name) __attribute__((export_name(#name)))
#define INPUT 1152
#define OUTPUT 16384
static float in[2][INPUT], out[2][OUTPUT];
static int channels, size, skip, made;
static uint64_t bytes;

API(input) float *input(int c) { return in[c]; }
API(output) float *output(int c) { return out[c]; }
API(payload) double payload(void) { return (double)bytes; }

static int emit(const float *left, const float *right, int count) {
    int discard = skip > count ? count : skip;
    skip -= discard;
    count -= discard;
    if (count < 0 || made + count > OUTPUT) return -1;
    memcpy(out[0] + made, left + discard, count * sizeof(float));
    if (channels == 2) memcpy(out[1] + made, right + discard, count * sizeof(float));
    made += count;
    return 0;
}

#if defined(XP_AAC)
#include <libavcodec/avcodec.h>
#include <libavutil/opt.h>
static AVCodecContext *encoder, *decoder;
static AVFrame *pcm, *decoded;
static AVPacket *packet;
static int64_t pts;

static int setup(int rate, int bps) {
    const AVCodec *enc = avcodec_find_encoder(AV_CODEC_ID_AAC);
    const AVCodec *dec = avcodec_find_decoder(AV_CODEC_ID_AAC);
    av_log_set_level(AV_LOG_QUIET);
    encoder = avcodec_alloc_context3(enc);
    decoder = avcodec_alloc_context3(dec);
    packet = av_packet_alloc();
    pcm = av_frame_alloc();
    decoded = av_frame_alloc();
    if (!enc || !dec || !encoder || !decoder || !packet || !pcm || !decoded) return -1;
    encoder->sample_rate = pcm->sample_rate = rate;
    encoder->sample_fmt = pcm->format = AV_SAMPLE_FMT_FLTP;
    encoder->bit_rate = bps;
    encoder->profile = AV_PROFILE_AAC_LOW;
    encoder->time_base = (AVRational){1, rate};
    av_channel_layout_default(&encoder->ch_layout, channels);
    if (avcodec_open2(encoder, enc, NULL) < 0) return -2;
    AVCodecParameters *params = avcodec_parameters_alloc();
    if (!params || avcodec_parameters_from_context(params, encoder) < 0 ||
        avcodec_parameters_to_context(decoder, params) < 0 ||
        avcodec_open2(decoder, dec, NULL) < 0) return -3;
    avcodec_parameters_free(&params);
    skip = encoder->initial_padding;
    pcm->nb_samples = encoder->frame_size;
    if (av_channel_layout_copy(&pcm->ch_layout, &encoder->ch_layout) < 0 ||
        av_frame_get_buffer(pcm, 0) < 0) return -4;
    return encoder->frame_size;
}

static int run(int n) {
    if (n) {
        if (av_frame_make_writable(pcm) < 0) return -1;
        pcm->pts = pts;
        pts += size;
        for (int c = 0; c < channels; c++) memcpy(pcm->data[c], in[c], size * sizeof(float));
    }
    if (avcodec_send_frame(encoder, n ? pcm : NULL) < 0) return -2;
    for (;;) {
        int r = avcodec_receive_packet(encoder, packet);
        if (r == AVERROR(EAGAIN) || r == AVERROR_EOF) break;
        if (r < 0) return -3;
        bytes += packet->size;
        if (avcodec_send_packet(decoder, packet) < 0) return -4;
        av_packet_unref(packet);
        for (;;) {
            int d = avcodec_receive_frame(decoder, decoded);
            if (d == AVERROR(EAGAIN)) break;
            if (d < 0 || decoded->format != AV_SAMPLE_FMT_FLTP ||
                decoded->ch_layout.nb_channels != channels ||
                emit((float *)decoded->data[0], (float *)decoded->data[1], decoded->nb_samples)) return -5;
            av_frame_unref(decoded);
        }
    }
    return made;
}
#elif defined(XP_MP3)
#include <lame/lame.h>
// Internal floating-point decoder used by LAME's own clipping checks.
// Keep overs above full scale for metering and subsequent playback gain.
extern int hip_decode1_unclipped(hip_t, unsigned char *, size_t, float *, float *);
static lame_t encoder;
static hip_t decoder;

static int setup(int rate, int bps) {
    encoder = lame_init();
    decoder = hip_decode_init();
    if (!encoder || !decoder) return -1;
    lame_set_num_channels(encoder, channels);
    lame_set_mode(encoder, channels == 1 ? MONO : JOINT_STEREO);
    lame_set_in_samplerate(encoder, rate);
    lame_set_out_samplerate(encoder, rate);
    lame_set_quality(encoder, 2);
    lame_set_brate(encoder, bps / 1000);
    lame_set_bWriteVbrTag(encoder, 0);
    lame_set_write_id3tag_automatic(encoder, 0);
    if (lame_init_params(encoder) < 0 || lame_get_brate(encoder) * 1000 != bps) return -2;
    skip = lame_get_encoder_delay(encoder) + 529;
    return lame_get_framesize(encoder);
}
static int run(int n) {
    unsigned char packet[16384];
    int nb = n ? lame_encode_buffer_ieee_float(encoder, in[0], in[1], n, packet, sizeof packet)
               : lame_encode_flush(encoder, packet, sizeof packet);
    if (nb < 0) return -1;
    bytes += nb;
    // HIP probes 194 bytes for a Xing header. A very short 32 kb/s
    // file can be just 192 bytes. Pad that probe, never the payload.
    if (!n && bytes < 194) {
        memset(packet + nb, 0, 194 - bytes);
        nb += 194 - bytes;
    }
    // HIP reports NEED_MORE when it completes a reservoir or parses
    // the first header even if another complete frame is still buffered.
    int empty = 0;
    while (empty < 2) {
        float l[1152], r[1152];
        int k = hip_decode1_unclipped(decoder, packet, nb, l, r);
        if (k < 0) return -2;
        nb = 0;
        if (k == 0) { empty++; continue; }
        empty = 0;
        for (int j = 0; j < k; j++) {
            l[j] *= 1.f / 32768;
            if (channels == 2) r[j] *= 1.f / 32768;
        }
        if (emit(l, r, k)) return -3;
    }
    return made;
}
#elif defined(XP_OPUS)
#include <opus/opus.h>
static OpusEncoder *encoder;
static OpusDecoder *decoder;
static int setup(int rate, int bps) {
    int error;
    encoder = opus_encoder_create(rate, channels, OPUS_APPLICATION_AUDIO, &error);
    decoder = opus_decoder_create(rate, channels, &error);
    if (!encoder || !decoder ||
        opus_encoder_ctl(encoder, OPUS_SET_BITRATE(bps)) ||
        opus_encoder_ctl(encoder, OPUS_SET_COMPLEXITY(8)) ||
        opus_encoder_ctl(encoder, OPUS_SET_VBR(1)) ||
        opus_encoder_ctl(encoder, OPUS_GET_LOOKAHEAD(&skip))) return -1;
    return rate / 50;  // 20 ms
}
static int run(int n) {
    float samples[2 * INPUT];
    unsigned char packet[1500];
    for (int i = 0; i < size; i++)
        for (int c = 0; c < channels; c++) samples[i * channels + c] = in[c][i];
    int nb = opus_encode_float(encoder, samples, size, packet, sizeof packet);
    if (nb <= 0) return -1;
    bytes += nb;
    int count = opus_decode_float(decoder, packet, nb, samples, size, 0);
    if (count != size) return -2;
    for (int i = 0; i < count; i++)
        for (int c = 0; c < channels; c++) in[c][i] = samples[i * channels + c];
    return emit(in[0], in[1], count) ? -3 : made;
}
#elif defined(XP_VORBIS)
#include <vorbis/vorbisenc.h>
static vorbis_dsp_state encoder, decoder;
static vorbis_block enc, dec;
static vorbis_info vi, stream;
static vorbis_comment tags, metadata;
static int setup(int rate, int bps) {
    vorbis_info_init(&vi);
    vorbis_info_init(&stream);
    vorbis_comment_init(&tags);
    vorbis_comment_init(&metadata);
    // Use nominal-rate VBR. Disabling packet management avoids searching
    // fifteen alternate quantizers per frame on low-rate mobile tiers.
    if (vorbis_encode_setup_managed(&vi, channels, rate, -1, bps, -1) ||
        vorbis_encode_ctl(&vi, OV_ECTL_RATEMANAGE2_SET, NULL) ||
        vorbis_encode_setup_init(&vi) ||
        vorbis_analysis_init(&encoder, &vi) || vorbis_block_init(&encoder, &enc)) return -1;
    ogg_packet id, comment, tables;
    if (vorbis_analysis_headerout(&encoder, &tags, &id, &comment, &tables) ||
        vorbis_synthesis_headerin(&stream, &metadata, &id) ||
        vorbis_synthesis_headerin(&stream, &metadata, &comment) ||
        vorbis_synthesis_headerin(&stream, &metadata, &tables) ||
        vorbis_synthesis_init(&decoder, &stream) || vorbis_block_init(&decoder, &dec)) return -2;
    return 1024;
}
static int run(int n) {
    if (n) {
        float **dst = vorbis_analysis_buffer(&encoder, n);
        if (!dst) return -1;
        for (int c = 0; c < channels; c++) memcpy(dst[c], in[c], n * sizeof(float));
    }
    if (vorbis_analysis_wrote(&encoder, n)) return -2;
    while (vorbis_analysis_blockout(&encoder, &enc) == 1) {
        ogg_packet packet;
        if (vorbis_analysis(&enc, NULL) || vorbis_bitrate_addblock(&enc)) return -3;
        while (vorbis_bitrate_flushpacket(&encoder, &packet) == 1) {
            bytes += packet.bytes;
            if (vorbis_synthesis(&dec, &packet) || vorbis_synthesis_blockin(&decoder, &dec)) return -4;
            float **data;
            int count;
            while ((count = vorbis_synthesis_pcmout(&decoder, &data)) > 0) {
                if (emit(data[0], channels == 2 ? data[1] : NULL, count)) return -5;
                if (vorbis_synthesis_read(&decoder, count)) return -6;
            }
        }
    }
    return made;
}
#endif

API(start) int start(int rate, int num_channels, int kbps) {
    if (size || num_channels < 1 || num_channels > 2 || kbps < 8 || kbps > 512) return -1;
    channels = num_channels;
    size = setup(rate, kbps * 1000);
    return size > INPUT ? -1 : size;
}

API(push) int push(int n) {
    if (size <= 0 || size > INPUT || n < 0 || n > size) return -10;
    for (int c = 0; c < channels; c++) memset(in[c] + n, 0, (size - n) * sizeof(float));
    made = 0;
    return run(n);
}
