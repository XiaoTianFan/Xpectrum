//! Stereo STFT for Open-Unmix. A single complex FFT of L + iR encodes
//! both real channels. Keep its training layout and periodic Hann window.
use super::fourier::{lanes, zero, Plan, C};
#[cfg(not(target_feature = "simd128"))]
use super::lanes::*;
use super::STATE;
#[cfg(target_feature = "simd128")]
use std::arch::wasm32::*;
const N: usize = 4096;
const H: usize = N / 4;
const B: usize = N / 2 + 1;

fn reflected(x: &[f32]) -> Vec<f32> {
    let mut v = vec![0.; x.len() + N + H * 3];
    v[N / 2..N / 2 + x.len()].copy_from_slice(x);
    for j in 0..N / 2 {
        v[j] = x[N / 2 - j];
        v[N / 2 + x.len() + j] = x[x.len() - j - 2];
    }
    v
}

#[no_mangle]
pub fn analyse(channels: usize, gain: f32) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let len = s.input.len() / channels;
        let frames = len / H + 1;
        let count = B * frames;
        let plan = s.plan.get_or_insert_with(|| Plan::new(N));
        assert_eq!(plan.n, N);
        let left = reflected(&s.input[..len]);
        let right = if channels == 2 {
            Some(reflected(&s.input[len..]))
        } else {
            None
        };
        s.output.resize(count * 4, 0.);
        let mut x = vec![zero(); N];
        for t in (0..frames).step_by(4) {
            for j in 0..N {
                let k = t * H + j;
                let load = |v: &[f32]| f32x4(v[k], v[k + H], v[k + 2 * H], v[k + 3 * H]);
                let win = f32x4_splat(gain * plan.window[j].powi(2) * 0.5);
                x[plan.reverse[j]] = C {
                    a: f32x4_mul(load(&left), win),
                    b: f32x4_mul(load(right.as_ref().unwrap_or(&left)), win),
                };
            }
            plan.fft(&mut x);
            let width = 4.min(frames - t);
            for k in 0..B {
                let u = x[k];
                let v = x[(N - k) % N];
                let stereo = [
                    f32x4_add(u.a, v.a),
                    f32x4_sub(u.b, v.b),
                    f32x4_add(u.b, v.b),
                    f32x4_sub(v.a, u.a),
                ];
                for (i, w) in stereo.into_iter().enumerate() {
                    let p = i * count + k * frames + t;
                    s.output[p..p + width].copy_from_slice(&lanes(w)[..width]);
                }
            }
        }
        s.output.as_ptr()
    })
}

#[no_mangle]
pub fn synthesise(channels: usize, gain: f32) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let frames = s.input.len() / (4 * B);
        let count = B * frames;
        let len = (frames - 1) * H;
        let plan = s.plan.get_or_insert_with(|| Plan::new(N));
        assert_eq!(plan.n, N);
        s.output.clear();
        s.output.resize(len * channels, 0.);
        let mut x = vec![zero(); N];
        // An inverse transform via the conjugate of the forward transform.
        for t in (0..frames).step_by(4) {
            for k in 0..B {
                let read = |c: usize| {
                    let p = c * count + k * frames + t;
                    if frames - t >= 4 {
                        // All four lanes are in bounds and unaligned loads are supported.
                        #[cfg(target_feature = "simd128")]
                        unsafe {
                            v128_load(s.input.as_ptr().add(p).cast())
                        }
                        #[cfg(not(target_feature = "simd128"))]
                        {
                            s.input[p..p + 4].try_into().unwrap()
                        }
                    } else {
                        let mut v = [0.; 4];
                        v[..frames - t].copy_from_slice(&s.input[p..p + frames - t]);
                        f32x4(v[0], v[1], v[2], v[3])
                    }
                };
                let (lr, li, rr, ri) = (read(0), read(1), read(2), read(3));
                x[plan.reverse[k]] = C {
                    a: f32x4_sub(lr, ri),
                    b: f32x4_neg(f32x4_add(li, rr)),
                };
                if k != 0 && k != N / 2 {
                    x[plan.reverse[N - k]] = C {
                        a: f32x4_add(lr, ri),
                        b: f32x4_sub(li, rr),
                    };
                }
            }
            plan.fft(&mut x);
            for j in 0..N {
                let win = f32x4_splat(plan.window[j].powi(2) / N as f32);
                let l = lanes(f32x4_mul(x[j].a, win));
                let r = lanes(f32x4_mul(x[j].b, win));
                for i in 0..4 {
                    let k = (t + i) * H + j;
                    if t + i < frames && k >= N / 2 && k < len + N / 2 {
                        let p = k - N / 2;
                        if channels == 2 {
                            s.output[p] += l[i];
                            s.output[p + len] -= r[i];
                        } else {
                            s.output[p] += (l[i] - r[i]) * 0.5;
                        }
                    }
                }
            }
        }
        for ch in s.output.chunks_exact_mut(len) {
            for (i, v) in ch.iter_mut().enumerate() {
                let w = if i < H {
                    plan.window[i + 3 * H]
                } else if i >= len - H {
                    plan.window[i + H - len]
                } else {
                    0.
                };
                *v /= gain * (1.5 - w.powi(4));
            }
        }
        s.output.as_ptr()
    })
}
