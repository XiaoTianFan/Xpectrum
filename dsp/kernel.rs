//! Fixed-size, four-frame real FFT for Xpectrum. See dsp/README.md for the ABI.
//! Each SIMD lane is an independent time window, never a different audio channel.
use std::arch::wasm32::*;
use std::cell::RefCell;
use std::f64::consts::TAU;

const N: usize = 2048;
const M: usize = N / 2;
const HOP: usize = 512;
const FRAMES: usize = 268; // 256 output frames plus overlap and SIMD alignment
const SAMPLES: usize = (FRAMES - 1) * HOP + N;

#[derive(Clone, Copy)]
struct Complex {
    r: v128,
    i: v128,
}

impl Complex {
    #[inline(always)]
    fn add(self, other: Self) -> Self {
        Self {
            r: f32x4_add(self.r, other.r),
            i: f32x4_add(self.i, other.i),
        }
    }

    #[inline(always)]
    fn sub(self, other: Self) -> Self {
        Self {
            r: f32x4_sub(self.r, other.r),
            i: f32x4_sub(self.i, other.i),
        }
    }

    #[inline(always)]
    fn mul(self, (re, im): (f32, f32)) -> Self {
        let a = f32x4_splat(re);
        let b = f32x4_splat(im);
        Self {
            r: f32x4_sub(f32x4_mul(self.r, a), f32x4_mul(self.i, b)),
            i: f32x4_add(f32x4_mul(self.i, a), f32x4_mul(self.r, b)),
        }
    }

    #[inline(always)]
    fn conj(self) -> Self {
        Self {
            r: self.r,
            i: f32x4_neg(self.i),
        }
    }

    #[inline(always)]
    fn power(self) -> v128 {
        f32x4_add(f32x4_mul(self.r, self.r), f32x4_mul(self.i, self.i))
    }
}

#[inline(always)]
fn read4(x: &[f32]) -> v128 {
    assert!(x.len() >= 4);
    // SAFETY: four consecutive floats are in bounds. v128_load allows unaligned input.
    unsafe { v128_load(x.as_ptr().cast()) }
}
#[inline(always)]
fn write4(x: &mut [f32], value: v128) {
    assert!(x.len() >= 4);
    // SAFETY: the checked mutable slice owns all 16 bytes. No alignment required.
    unsafe {
        v128_store(x.as_mut_ptr().cast(), value);
    }
}
// Transpose between four adjacent samples and four simultaneous frames.
#[inline(always)]
fn transpose([a, b, c, d]: [v128; 4]) -> [v128; 4] {
    let ab0 = i32x4_shuffle::<0, 4, 1, 5>(a, b);
    let ab1 = i32x4_shuffle::<2, 6, 3, 7>(a, b);
    let cd0 = i32x4_shuffle::<0, 4, 1, 5>(c, d);
    let cd1 = i32x4_shuffle::<2, 6, 3, 7>(c, d);
    [
        i64x2_shuffle::<0, 2>(ab0, cd0),
        i64x2_shuffle::<1, 3>(ab0, cd0),
        i64x2_shuffle::<0, 2>(ab1, cd1),
        i64x2_shuffle::<1, 3>(ab1, cd1),
    ]
}

struct Plan {
    window: [f32; N],
    repair_window: [f32; N],
    reverse: [usize; M],
    roots: [(f32, f32); M],
    split: [(f32, f32); M / 2 + 1],
    fft: [Complex; M],
    bins: [Complex; M + 1],
    power: [v128; M],
}

impl Plan {
    fn new() -> Self {
        let zero = Complex {
            r: f32x4_splat(0.),
            i: f32x4_splat(0.),
        };
        Self {
            window: std::array::from_fn(|i| {
                (0.5 - 0.5 * (TAU * i as f64 / (N - 1) as f64).cos()) as f32
            }),
            // Periodic Vorbis window. At half-window hops the squared
            // weights of the two overlapping frames sum to one.
            repair_window: std::array::from_fn(|i| {
                ((TAU / 4.) * (0.5 - 0.5 * (TAU * i as f64 / N as f64).cos())).sin() as f32
            }),
            reverse: std::array::from_fn(|i: usize| i.reverse_bits() >> (usize::BITS - M.ilog2())),
            roots: std::array::from_fn(|k| {
                let angle = -TAU * k as f64 / M as f64;
                (angle.cos() as f32, angle.sin() as f32)
            }),
            // -i exp(-2 pi i k/N) / 2
            split: std::array::from_fn(|k| {
                let angle = -TAU * k as f64 / N as f64;
                ((0.5 * angle.sin()) as f32, (-0.5 * angle.cos()) as f32)
            }),
            fft: [zero; M],
            bins: [zero; M + 1],
            power: [zero.r; M],
        }
    }

    #[inline(always)]
    fn butterfly(a: Complex, b: Complex, c: Complex, d: Complex) -> [Complex; 4] {
        let even = a.add(b);
        let odd = c.add(d);
        let diff = c.sub(d);
        let rot = Complex {
            r: diff.i,
            i: f32x4_neg(diff.r),
        };
        [
            even.add(odd),
            a.sub(b).add(rot),
            even.sub(odd),
            a.sub(b).sub(rot),
        ]
    }

    #[inline(always)]
    fn radix4<const Q: usize>(&mut self) {
        // The inputs are in binary bit-reversed order, hence B and C swap.
        for block in self.fft.chunks_exact_mut(4 * Q) {
            for j in 0..Q {
                let k = j * (M / (4 * Q));
                let a = block[j];
                let mut b = block[j + Q];
                let mut c = block[j + 2 * Q];
                let mut d = block[j + 3 * Q];
                if Q != 1 {
                    b = b.mul(self.roots[2 * k]);
                    c = c.mul(self.roots[k]);
                    d = d.mul(self.roots[3 * k]);
                }
                let y = Self::butterfly(a, b, c, d);
                for n in 0..4 {
                    block[j + n * Q] = y[n];
                }
            }
        }
    }

    fn finish_transform(&mut self) {
        self.radix4::<4>();
        self.radix4::<16>();
        self.radix4::<64>();
        self.radix4::<256>();
    }

    fn window<const STEP: usize>(&self) -> &[f32; N] {
        if STEP == 1 {
            &self.window
        } else {
            &self.repair_window
        }
    }
    fn forward<const STEP: usize>(&mut self, input: &[f32]) {
        // STEP = 1 for the editor and 2 for peak repair. Load each
        // sample once and perform the first radix-4 stage in registers.
        // Binary bit reversal puts quarters 0, 2, 1, 3 next to each other.
        let input = &input[..N + 3 * STEP * HOP];
        for j in (0..HOP).step_by(4) {
            let xs: [_; 10] = std::array::from_fn(|k| {
                if k < 4 + 3 * STEP {
                    read4(&input[j + k * HOP..])
                } else {
                    f32x4_splat(0.)
                }
            });
            let load = |c: usize| {
                let w = read4(&self.window::<STEP>()[j + c * HOP..]);
                transpose(std::array::from_fn(|r| f32x4_mul(xs[STEP * r + c], w)))
            };
            let a = load(0);
            let b = load(2);
            let c = load(1);
            let d = load(3);
            for t in 0..2 {
                let get = |x: [v128; 4]| Complex {
                    r: x[2 * t],
                    i: x[2 * t + 1],
                };
                let y = Self::butterfly(get(a), get(b), get(c), get(d));
                let k = self.reverse[j / 2 + t];
                self.fft[k..k + 4].copy_from_slice(&y);
            }
        }
        self.finish_transform();
        // Unpack the even / odd real FFTs from a single half-size complex FFT.
        let half = f32x4_splat(0.5);
        for k in 0..=M / 2 {
            let a = self.fft[k];
            let b = self.fft[(M - k) % M].conj();
            let sum = a.add(b);
            let even = Complex {
                r: f32x4_mul(sum.r, half),
                i: f32x4_mul(sum.i, half),
            };
            let odd = a.sub(b).mul(self.split[k]);
            self.bins[k] = even.add(odd);
            self.bins[M - k] = even.sub(odd).conj();
        }
    }

    // For the inverse correlation only the first few lags are used.
    // Once the required prefix fits in one radix branch, every higher
    // stage needs only that prefix from each of its four children.
    #[inline(always)]
    fn prefix<const Q: usize>(&mut self, take: usize) {
        if take > Q {
            self.radix4::<Q>();
            return;
        }
        for block in self.fft.chunks_exact_mut(4 * Q) {
            for j in 0..take {
                let k = j * (M / (4 * Q));
                let even = block[j].add(block[j + Q].mul(self.roots[2 * k]));
                let odd = block[j + 2 * Q]
                    .mul(self.roots[k])
                    .add(block[j + 3 * Q].mul(self.roots[3 * k]));
                block[j] = even.add(odd);
            }
        }
    }

    // Real and even spectrum. Pack pairs of correlation samples
    // directly, without first materializing a complex spectrum.
    fn correlation(&mut self, weight: &[v128; M + 1], lags: usize) {
        let half = f32x4_splat(0.5);
        for k in 0..=M / 2 {
            let (a, b) = (weight[k], weight[M - k]);
            let even = f32x4_mul(f32x4_add(a, b), half);
            let delta = f32x4_sub(a, b);
            let (r, i) = self.split[k];
            let odd = f32x4_mul(delta, f32x4_splat(r));
            let i = f32x4_mul(delta, f32x4_splat(i));
            self.fft[self.reverse[k]] = Complex {
                r: f32x4_add(even, odd),
                i,
            };
            if k > 0 {
                self.fft[self.reverse[M - k]] = Complex {
                    r: f32x4_sub(even, odd),
                    i,
                };
            }
        }
        let take = lags.div_ceil(2);
        self.radix4::<1>();
        self.prefix::<4>(take);
        self.prefix::<16>(take);
        self.prefix::<64>(take);
        self.prefix::<256>(take);
    }

    fn inverse_raw(&mut self) {
        let half = f32x4_splat(0.5);
        for k in 0..=M / 2 {
            let a = self.bins[k];
            let b = self.bins[M - k].conj();
            let sum = a.add(b);
            let even = Complex {
                r: f32x4_mul(sum.r, half),
                i: f32x4_mul(sum.i, half),
            };
            let (r, i) = self.split[k];
            let odd = a.sub(b).mul((r, -i));
            self.fft[self.reverse[k]] = even.add(odd).conj();
            if k > 0 {
                self.fft[self.reverse[M - k]] = even.sub(odd);
            }
        }
        self.radix4::<1>();
        self.finish_transform();
    }
    fn inverse<const STEP: usize>(&mut self, sums: &mut [f32]) {
        self.inverse_raw();
        // Unpack adjacent even/odd pairs and undo the conjugate. Add
        // the frames in time order to retain the original rounding.
        let sums = &mut sums[..N + 3 * STEP * HOP];
        for j in (0..N).step_by(4) {
            let a = self.fft[j / 2];
            let b = self.fft[j / 2 + 1];
            let y = transpose([a.r, a.i, b.r, b.i]);
            let w = f32x4_mul(
                read4(&self.window::<STEP>()[j..]),
                f32x4(1. / M as f32, -1. / M as f32, 1. / M as f32, -1. / M as f32),
            );
            for c in 0..4 {
                let target = &mut sums[j + c * STEP * HOP..];
                let v = f32x4_add(read4(target), f32x4_mul(y[c], w));
                write4(target, v);
            }
        }
    }
}

// A private workspace per worker. JS copies audio in/out via the offsets below.
// No allocator calls, growing memories, or JS callbacks occur during processing.
struct Kernel {
    plan: Plan,
    input: Box<[f32]>,
    output: Box<[f32]>,
    weights: Box<[u8]>,
    levels: Box<[u16]>,
    row_bins: [u16; M],
    normalization: Box<[f32]>,
    peaks: [f32; FRAMES],
    models: [[f64; 49]; 2],
    lattice: [Box<[v128]>; 2],
}

impl Kernel {
    fn new() -> Self {
        Self {
            plan: Plan::new(),
            input: vec![0.; SAMPLES].into_boxed_slice(),
            output: vec![0.; SAMPLES].into_boxed_slice(),
            weights: vec![0; FRAMES * M].into_boxed_slice(),
            levels: vec![0; FRAMES * M].into_boxed_slice(),
            row_bins: [0; M],
            normalization: vec![0.; 16 * HOP].into_boxed_slice(),
            peaks: [0.; FRAMES],
            models: [[0.; 49]; 2],
            lattice: std::array::from_fn(|_| vec![f64x2_splat(0.); 576].into_boxed_slice()),
        }
    }

    fn analyze(&mut self, frames: usize, height: usize, top: usize) {
        assert!(frames <= FRAMES && top + height <= M);
        for f in (0..frames).step_by(4) {
            self.plan.forward::<1>(&self.input[f * HOP..]);
            let mut max = f32x4_splat(0.);
            for k in 0..M {
                let p = self.plan.bins[k].power();
                max = f32x4_pmax(max, p);
                // Keep the exponent and the high 8 mantissa bits of nonnegative power.
                self.plan.power[k] = u32x4_shr(p, 15);
            }
            self.peaks[f] = f32x4_extract_lane::<0>(max);
            self.peaks[f + 1] = f32x4_extract_lane::<1>(max);
            self.peaks[f + 2] = f32x4_extract_lane::<2>(max);
            self.peaks[f + 3] = f32x4_extract_lane::<3>(max);
            let data = &mut self.levels[f * M..(f + 4) * M];
            for y in 0..height {
                let p = self.plan.power[self.row_bins[y] as usize];
                data[top + y] = u32x4_extract_lane::<0>(p) as u16;
                data[top + y + M] = u32x4_extract_lane::<1>(p) as u16;
                data[top + y + M * 2] = u32x4_extract_lane::<2>(p) as u16;
                data[top + y + M * 3] = u32x4_extract_lane::<3>(p) as u16;
            }
        }
    }

    // Offline restoration also needs the Nyquist bin. The watermark
    // worker requests only the carrier band. Both fit 64 frames.
    fn read_band(&mut self, frames: usize, width: usize) {
        assert!(frames <= 64 && width <= M + 1);
        for f in (0..frames).step_by(4) {
            self.plan.forward::<1>(&self.input[f * HOP..]);
            let end = width / 4 * 4;
            for k in (0..end).step_by(4) {
                let a = &self.plan.bins[k..k + 4];
                for (part, y) in [
                    transpose([a[0].r, a[1].r, a[2].r, a[3].r]),
                    transpose([a[0].i, a[1].i, a[2].i, a[3].i]),
                ]
                .into_iter()
                .enumerate()
                {
                    for c in 0..4 {
                        write4(&mut self.output[((f + c) * 2 + part) * width + k..], y[c]);
                    }
                }
            }
            for k in end..width {
                let z = self.plan.bins[k];
                for (part, v) in [z.r, z.i].into_iter().enumerate() {
                    let base = (f * 2 + part) * width + k;
                    self.output[base] = f32x4_extract_lane::<0>(v);
                    self.output[base + 2 * width] = f32x4_extract_lane::<1>(v);
                    self.output[base + 4 * width] = f32x4_extract_lane::<2>(v);
                    self.output[base + 6 * width] = f32x4_extract_lane::<3>(v);
                }
            }
        }
    }

    fn inverse_band(&mut self, frames: usize, width: usize) {
        assert!(frames > 0 && frames <= 64 && width <= M + 1);
        let padded = frames.next_multiple_of(4);
        self.input[frames * 2 * width..padded * 2 * width].fill(0.);
        self.output[..(padded - 1) * HOP + N].fill(0.);
        self.plan.bins[width..].fill(Complex {
            r: f32x4_splat(0.),
            i: f32x4_splat(0.),
        });
        for f in (0..frames).step_by(4) {
            let get = |i: usize| {
                f32x4(
                    self.input[i],
                    self.input[i + 2 * width],
                    self.input[i + 4 * width],
                    self.input[i + 6 * width],
                )
            };
            let end = width / 4 * 4;
            for k in (0..end).step_by(4) {
                let load = |part: usize| {
                    transpose(std::array::from_fn(|c| {
                        read4(&self.input[((f + c) * 2 + part) * width + k..])
                    }))
                };
                let r = load(0);
                let i = load(1);
                for c in 0..4 {
                    self.plan.bins[k + c] = Complex { r: r[c], i: i[c] };
                }
            }
            for k in end..width {
                let i = f * 2 * width + k;
                self.plan.bins[k] = Complex {
                    r: get(i),
                    i: get(i + width),
                };
            }
            self.plan.inverse::<1>(&mut self.output[f * HOP..]);
        }
    }

    // Add the windowed changes to the original PCM, in place. Shift the
    // result to the beginning of input for the next analysis. The right-hand
    // overlap must match the following block but only its owner counts clips.
    fn mix(
        &mut self,
        offset: usize,
        length: usize,
        start: usize,
        frames: usize,
        owned: usize,
    ) -> u32 {
        assert!(length % HOP == 0 && owned % HOP == 0);
        let zero = f32x4_splat(0.);
        let one = f32x4_splat(1.);
        let mut clips = 0;
        for base in (0..length).step_by(HOP) {
            let hop = start + base / HOP;
            let first = (hop + 1).saturating_sub(frames);
            let last = hop.min(3);
            let norm = &self.normalization[(first * 4 + last) * HOP..][..HOP];
            let delta = &self.output[offset + base..][..HOP];
            for j in (0..HOP).step_by(4) {
                let src = read4(&self.input[offset + base + j..]);
                let change = read4(&delta[j..]);
                let value = f32x4_add(src, f32x4_mul(change, read4(&norm[j..])));
                let affected = f32x4_ne(change, zero);
                if base < owned {
                    let over = f32x4_gt(f32x4_abs(value), one);
                    clips += i32x4_bitmask(v128_and(over, affected)).count_ones();
                }
                let clamped = f32x4_pmin(one, f32x4_pmax(f32x4_neg(one), value));
                write4(
                    &mut self.input[base + j..],
                    v128_bitselect(clamped, src, affected),
                );
            }
        }
        clips
    }

    fn gain(&mut self, frames: usize, gain_delta: f32, repeated: bool) {
        assert!(frames > 0 && frames <= FRAMES);
        let padded = frames.next_multiple_of(4);
        self.output[..(padded - 1) * HOP + N].fill(0.);
        self.weights[frames * M..padded * M].fill(0);
        let scale = f32x4_splat(gain_delta / 255.);
        // A straight frequency band has the same weight in every window.
        // Reuse the analysis scratch space until the next analyze call.
        if repeated {
            for k in 0..M {
                self.plan.power[k] = f32x4_mul(f32x4_splat(self.weights[k] as f32), scale);
            }
        }
        for f in (0..frames).step_by(4) {
            self.plan.forward::<1>(&self.input[f * HOP..]);
            if repeated {
                if f + 4 > frames {
                    let valid = i32x4_lt(i32x4(0, 1, 2, 3), i32x4_splat((frames - f) as i32));
                    for v in &mut self.plan.power {
                        *v = v128_and(*v, valid);
                    }
                }
                for (x, factor) in self.plan.bins.iter_mut().zip(self.plan.power.iter()) {
                    x.r = f32x4_mul(x.r, *factor);
                    x.i = f32x4_mul(x.i, *factor);
                }
            } else {
                let w = &self.weights[f * M..(f + 4) * M];
                for k in 0..M {
                    let alpha = f32x4(
                        w[k] as f32,
                        w[k + M] as f32,
                        w[k + M * 2] as f32,
                        w[k + M * 3] as f32,
                    );
                    let factor = f32x4_mul(alpha, scale);
                    let x = &mut self.plan.bins[k];
                    x.r = f32x4_mul(x.r, factor);
                    x.i = f32x4_mul(x.i, factor);
                }
            }
            self.plan.bins[M] = Complex {
                r: f32x4_splat(0.),
                i: f32x4_splat(0.),
            };
            self.plan.inverse::<1>(&mut self.output[f * HOP..]);
        }
    }
}

thread_local!(static KERNEL: RefCell<Kernel> = RefCell::new(Kernel::new()));

#[no_mangle]
pub fn input() -> *const f32 {
    KERNEL.with_borrow(|k| k.input.as_ptr())
}
#[no_mangle]
pub fn output() -> *const f32 {
    KERNEL.with_borrow(|k| k.output.as_ptr())
}
#[no_mangle]
pub fn weights() -> *const u8 {
    KERNEL.with_borrow(|k| k.weights.as_ptr())
}
#[no_mangle]
pub fn levels() -> *const u16 {
    KERNEL.with_borrow(|k| k.levels.as_ptr())
}
#[no_mangle]
pub fn normalization() -> *const f32 {
    KERNEL.with_borrow(|k| k.normalization.as_ptr())
}
#[no_mangle]
pub fn mix(offset: usize, length: usize, start: usize, frames: usize, owned: usize) -> u32 {
    KERNEL.with_borrow_mut(|k| k.mix(offset, length, start, frames, owned))
}
#[no_mangle]
pub fn row_bins() -> *const u16 {
    KERNEL.with_borrow(|k| k.row_bins.as_ptr())
}
#[no_mangle]
pub fn peaks() -> *const f32 {
    KERNEL.with_borrow(|k| k.peaks.as_ptr())
}
#[no_mangle]
pub fn analyze(frames: usize, height: usize, top: usize) {
    KERNEL.with_borrow_mut(|k| k.analyze(frames, height, top));
}
#[no_mangle]
pub fn gain(frames: usize, gain_delta: f32, repeated: bool) {
    KERNEL.with_borrow_mut(|k| k.gain(frames, gain_delta, repeated));
}
#[no_mangle]
pub fn read_band(frames: usize, width: usize) {
    KERNEL.with_borrow_mut(|k| k.read_band(frames, width));
}
#[no_mangle]
pub fn inverse_band(frames: usize, width: usize) {
    KERNEL.with_borrow_mut(|k| k.inverse_band(frames, width));
}

// One dilated temporal convolution in the shared scratch area. The
// 20-component frames are followed by 20 biases and three 20×20 matrices.
// Keep an output frame in five SIMD accumulators through all three taps.
#[no_mangle]
pub fn breath_layer(frames: usize, dilation: usize) {
    const D: usize = 20;
    assert!(frames <= (SAMPLES - D - 3 * D * D) / D && dilation <= 512);
    KERNEL.with_borrow_mut(|k| {
        let (input, parameters) = k.input.split_at(frames * D);
        let (bias, weights) = parameters.split_at(D);
        let init: [v128; 5] = std::array::from_fn(|i| read4(&bias[i * 4..]));
        let slope = f32x4_splat(0.1);
        for f in 0..frames {
            let mut sums = init;
            for tap in 0..3 {
                let pos = f + tap * dilation;
                if pos < dilation || pos - dilation >= frames {
                    continue;
                }
                let start = (pos - dilation) * D;
                let rows = weights[tap * D * D..(tap + 1) * D * D].chunks_exact(D);
                for (&v, row) in input[start..start + D].iter().zip(rows) {
                    let x = f32x4_splat(v);
                    for (i, y) in sums.iter_mut().enumerate() {
                        *y = f32x4_add(*y, f32x4_mul(x, read4(&row[i * 4..])));
                    }
                }
            }
            let out = &mut k.output[f * D..(f + 1) * D];
            for (i, y) in sums.into_iter().enumerate() {
                write4(&mut out[i * 4..], f32x4_pmax(y, f32x4_mul(y, slope)));
            }
        }
    });
}

// For four overlapping frames, evaluate the gradient and the first
// lags of the normal equations of the weighted spectral fit. Layout:
// overlap-added gradient followed by four independent correlation rows.
// A five-bin maximum keeps leakage around narrow harmonics together.
#[no_mangle]
pub fn peak_projection(lags: usize, floor: f32) {
    assert!(lags <= HOP);
    KERNEL.with_borrow_mut(|k| {
        let plan = &mut k.plan;
        plan.forward::<2>(&k.input);
        let zero = f32x4_splat(0.);
        let mut power = [zero; M + 5];
        let mut average = zero;
        for j in 0..=M {
            let p = plan.bins[j].power();
            power[j + 2] = p;
            average = f32x4_add(average, p);
        }
        let t = f32x4_add(
            f32x4_splat(1e-15),
            f32x4_mul(average, f32x4_splat(floor / ((M + 1) as f32))),
        );
        let mut weight = [zero; M + 1];
        for j in 0..=M {
            let p = power[j + 2];
            let left = f32x4_pmax(power[j], power[j + 1]);
            let right = f32x4_pmax(power[j + 3], power[j + 4]);
            let high = f32x4_pmax(f32x4_pmax(left, right), p);
            let q = f32x4_div(t, f32x4_add(t, f32x4_sqrt(f32x4_mul(p, high))));
            weight[j] = q;
            let bin = &mut plan.bins[j];
            bin.r = f32x4_mul(bin.r, q);
            bin.i = f32x4_mul(bin.i, q);
        }
        let offset = N + 6 * HOP;
        k.output[..offset].fill(0.);
        plan.inverse::<2>(&mut k.output);
        plan.correlation(&weight, lags);
        for j in 0..lags {
            let z = plan.fft[j / 2];
            let v = if j % 2 == 0 { z.r } else { f32x4_neg(z.i) };
            let q = f32x4_mul(v, f32x4_splat(1. / M as f32));
            k.output[offset + j] = f32x4_extract_lane::<0>(q);
            k.output[offset + lags + j] = f32x4_extract_lane::<1>(q);
            k.output[offset + 2 * lags + j] = f32x4_extract_lane::<2>(q);
            k.output[offset + 3 * lags + j] = f32x4_extract_lane::<3>(q);
        }
    });
}

// Weighted complex correlations for delayed room prediction. Reuse the
// existing FFT workspace. Input planes are real, imaginary, then weight
// with three zero samples of SIMD padding after each plane. Zero weights
// exclude the context and the seams between unrelated passages.
#[no_mangle]
pub fn room_covariance(length: usize, lag: usize, stride: usize, taps: usize) {
    KERNEL.with_borrow_mut(|k| {
        let n = length + 3;
        let (r, rest) = k.input.split_at(n);
        let (i, w) = rest.split_at(n);
        let cols = taps + 1;
        let start = lag + (taps - 1) * stride;
        let sum = |x: v128| {
            f32x4_extract_lane::<0>(x)
                + f32x4_extract_lane::<1>(x)
                + f32x4_extract_lane::<2>(x)
                + f32x4_extract_lane::<3>(x)
        };
        for j in 0..taps {
            let delay = lag + j * stride;
            for h in j..cols {
                let back = if h == taps { 0 } else { lag + h * stride };
                let mut re = f32x4_splat(0.);
                let mut im = f32x4_splat(0.);
                for p in (start..length).step_by(4) {
                    let weight = read4(&w[p..]);
                    let a = f32x4_mul(weight, read4(&r[p - delay..]));
                    let b = f32x4_mul(weight, read4(&i[p - delay..]));
                    let x = read4(&r[p - back..]);
                    let y = read4(&i[p - back..]);
                    re = f32x4_add(re, f32x4_add(f32x4_mul(a, x), f32x4_mul(b, y)));
                    im = f32x4_add(im, f32x4_sub(f32x4_mul(a, y), f32x4_mul(b, x)));
                }
                k.output[j * cols + h] = sum(re);
                k.output[taps * cols + j * cols + h] = sum(im);
            }
        }
    });
}

// Input has one real neighbour at each end (NaN where absent). Reduction
// over the chunk returns both extrema, their counts of adjacent equal pairs,
// and a sparse superset of possible plateau starts. All indices are <2^24.
// The exact detector, including dither tolerance, remains in findPeaks.
#[no_mangle]
pub fn peak_survey(length: usize, capacity: usize) -> usize {
    assert!(length + 5 <= SAMPLES);
    KERNEL.with_borrow_mut(|k| {
        let x = &k.input;
        let out = &mut k.output;
        let zero = f32x4_splat(0.);
        let (mut hi, mut lo) = (zero, zero);
        let whole = length & !3;
        for i in (0..whole).step_by(4) {
            let v = read4(&x[1 + i..]);
            hi = f32x4_pmax(hi, v);
            lo = f32x4_pmin(lo, v);
        }
        let max = |x| {
            f32x4_extract_lane::<0>(x)
                .max(f32x4_extract_lane::<1>(x))
                .max(f32x4_extract_lane::<2>(x))
                .max(f32x4_extract_lane::<3>(x))
        };
        let (mut top, mut bottom) = (max(hi), -max(f32x4_neg(lo)));
        for &v in &x[whole + 1..length + 1] {
            top = top.max(v);
            bottom = bottom.min(v);
        }
        let (mut pos, mut neg, mut n) = (0, 0, 0);
        for i in (0..length).step_by(4) {
            let prev = read4(&x[i..]);
            let v = read4(&x[1 + i..]);
            let high = f32x4_eq(v, f32x4_splat(top));
            let low = f32x4_eq(v, f32x4_splat(bottom));
            let repeated = f32x4_eq(v, prev);
            let valid = if i < whole {
                15
            } else {
                (1 << (length - i)) - 1
            };
            pos += (i32x4_bitmask(v128_and(high, repeated)) & valid).count_ones();
            neg += (i32x4_bitmask(v128_and(low, repeated)) & valid).count_ones();
            if capacity == 0 || n > capacity {
                continue;
            }
            let a = f32x4_abs(v);
            let diff = f32x4_abs(f32x4_sub(read4(&x[2 + i..]), v));
            let bound = f32x4_pmin(
                f32x4_mul(a, f32x4_splat(0.001001)),
                f32x4_add(f32x4_splat(0.0000992), f32x4_mul(a, f32x4_splat(1.001e-7))),
            );
            let near = v128_or(v128_or(high, low), f32x4_le(diff, bound));
            let slope = v128_or(
                f32x4_gt(v, f32x4_pmax(prev, zero)),
                f32x4_lt(v, f32x4_pmin(prev, zero)),
            );
            let mut bits = i32x4_bitmask(v128_and(near, slope)) & valid;
            while bits != 0 {
                out[4 + n] = (i + bits.trailing_zeros() as usize) as f32;
                n += 1;
                bits &= bits - 1;
            }
        }
        out[..4].copy_from_slice(&[top, bottom, pos as f32, neg as f32]);
        n
    })
}

// Two independent Burg fits at once. One peak per lane keeps each sum
// in observation order, including near-singular, low-frequency signals.
// Unequal contexts or an early stop use the portable fit instead.
#[no_mangle]
pub fn peak_models() -> *const f64 {
    KERNEL.with_borrow(|k| k.models.as_ptr().cast())
}
#[no_mangle]
pub fn peak_pair(p: usize, a: usize, b: usize, c: usize, d: usize) -> bool {
    assert!(p > 0 && p <= 48 && a >= 6 * p && c >= 6 * p);
    KERNEL.with_borrow_mut(|k| {
        let n = 6 * p;
        // Only the first 2*n elements are read, all refreshed below.
        let zero = f64x2_splat(0.);
        let [f, r] = &mut k.lattice;
        let (mut power, mut cross, mut energy) = (zero, zero, zero);
        for (base, u, v) in [(0, a - n, c - n), (n, b, d)] {
            let l = &k.input[u..u + n];
            let h = &k.input[v..v + n];
            let mut prev = zero;
            for i in 0..n {
                let x = f64x2(l[i] as f64, h[i] as f64);
                f[base + i] = x;
                r[base + i] = x;
                let xx = f64x2_mul(x, x);
                power = f64x2_add(power, xx);
                if i > 0 {
                    cross = f64x2_add(cross, f64x2_mul(x, prev));
                    energy = f64x2_add(energy, f64x2_add(xx, f64x2_mul(prev, prev)));
                }
                prev = x;
            }
        }
        if v128_any_true(f64x2_eq(power, zero)) {
            return false;
        }
        let floor = f64x2_mul(power, f64x2_splat(1e-10));
        let ridge = f64x2_mul(power, f64x2_splat(1e-8));
        let mut coeff = [zero; 49];
        coeff[0] = f64x2_splat(1.);
        for m in 1..=p {
            if v128_any_true(f64x2_lt(energy, floor)) {
                return false;
            }
            let alpha = f64x2_div(f64x2_mul(cross, f64x2_splat(-2.)), f64x2_add(energy, ridge));
            for j in 1..=m / 2 {
                let u = coeff[j];
                let v = coeff[m - j];
                coeff[j] = f64x2_add(u, f64x2_mul(alpha, v));
                coeff[m - j] = f64x2_add(v, f64x2_mul(alpha, u));
            }
            coeff[m] = alpha;
            if m == p {
                break;
            }
            cross = zero;
            energy = zero;
            for base in [0, n] {
                let forward = &mut f[base + m..base + n];
                let backward = &mut r[base..base + n - m];
                let mut prev = f64x2_add(backward[0], f64x2_mul(alpha, forward[0]));
                forward[0] = f64x2_add(forward[0], f64x2_mul(alpha, backward[0]));
                backward[0] = prev;
                for (u, v) in forward.iter_mut().zip(backward).skip(1) {
                    let w = f64x2_add(*u, f64x2_mul(alpha, *v));
                    let t = f64x2_add(*v, f64x2_mul(alpha, *u));
                    *u = w;
                    *v = t;
                    cross = f64x2_add(cross, f64x2_mul(w, prev));
                    energy = f64x2_add(energy, f64x2_add(f64x2_mul(w, w), f64x2_mul(prev, prev)));
                    prev = t;
                }
            }
        }
        for (i, &v) in coeff[..=p].iter().enumerate() {
            k.models[0][i] = f64x2_extract_lane::<0>(v);
            k.models[1][i] = f64x2_extract_lane::<1>(v);
        }
        true
    })
}
