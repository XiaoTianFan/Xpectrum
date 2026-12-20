//! Band-limited arbitrary-rate converter. Positions and filter margins are
//! prepared by the shared editor time map. Keep one lazy polyphase bank for
//! flat intervals; build changing kernels directly from the same prototype.
use std::arch::wasm32::*;
use std::cell::RefCell;

#[derive(Default)]
struct Bank {
    width: f64,
    phases: usize,
    taps: usize,
    ready: Vec<bool>,
    coefficients: Vec<f32>,
}

impl Bank {
    fn reset(&mut self, width: f64, radius: usize, resolution: usize) {
        if self.width == width {
            return;
        }
        self.width = width;
        self.taps = ((radius as f64 * width).ceil() as usize * 2).next_multiple_of(16);
        self.phases = ((resolution as f64 / width).ceil() as usize).next_multiple_of(16);
        self.coefficients.resize((self.phases + 1) * self.taps, 0.);
        self.ready.resize(self.phases + 1, false);
        self.ready.fill(false);
    }

    fn ensure(&mut self, index: usize, h: &[f32], resolution: usize) {
        if self.ready[index] {
            return;
        }
        self.ready[index] = true;
        let step = resolution as f64 / self.width;
        let start = index * self.taps;
        let center = (h.len() / 2 - 1) as f64;
        let mut at =
            center + (1. - (self.taps / 2) as f64 - index as f64 / self.phases as f64) * step;
        for coefficient in &mut self.coefficients[start..start + self.taps] {
            *coefficient = (sample(h, at) / self.width) as f32;
            at += step;
        }
    }
}

#[derive(Default)]
struct State {
    h: Vec<f32>,
    radius: usize,
    resolution: usize,
    src: Vec<f32>,
    out: Vec<f32>,
    positions: Vec<f64>,
    widths: Vec<f64>,
    bank: Bank,
}

thread_local! {
    static STATE:RefCell<State>=RefCell::new(State::default());
}

#[no_mangle]
pub fn kernel(radius: usize, resolution: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.h.resize(2 * (radius + 9) * resolution + 2, 0.);
        s.radius = radius;
        s.resolution = resolution;
        s.h[9 * resolution..].as_mut_ptr()
    })
}

#[no_mangle]
pub fn prepare(length: usize, count: usize, channels: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.src.resize(length * channels, 0.);
        s.out.resize(count * channels, 0.);
        s.positions.resize(count, 0.);
        s.widths.resize(count, 0.);
        s.src.as_mut_ptr()
    })
}
#[no_mangle]
pub fn positions() -> *mut f64 {
    STATE.with_borrow_mut(|s| s.positions.as_mut_ptr())
}
#[no_mangle]
pub fn widths() -> *mut f64 {
    STATE.with_borrow_mut(|s| s.widths.as_mut_ptr())
}

#[inline(always)]
fn sample(h: &[f32], at: f64) -> f64 {
    if at < 0. || at > (h.len() - 2) as f64 {
        return 0.;
    }
    let k = at as usize;
    h[k] as f64 + (h[k + 1] as f64 - h[k] as f64) * (at - k as f64)
}

#[inline(always)]
fn sum(acc: [v128; 4]) -> f32 {
    let x = f32x4_add(f32x4_add(acc[0], acc[1]), f32x4_add(acc[2], acc[3]));
    let y = f32x4_add(x, i32x4_shuffle::<2, 3, 0, 1>(x, x));
    f32x4_extract_lane::<0>(y) + f32x4_extract_lane::<1>(y)
}

#[inline(always)]
fn dot<const STEREO: bool, const BLEND: bool>(
    s: &State,
    n: usize,
    first: usize,
    row: usize,
    weight: f32,
) -> (f32, f32) {
    let taps = s.bank.taps;
    let h = &s.bank.coefficients;
    assert!(first + taps <= n && (!STEREO || s.src.len() >= 2 * n));
    assert!(row + taps * (1 + BLEND as usize) <= h.len());
    let u = f32x4_splat(weight);
    let mut left = [f32x4_splat(0.); 4];
    let mut right = left;
    // The bank is padded to a multiple of 16. The complete input and
    // coefficient ranges have been checked above, including the next row.
    unsafe {
        let src = s.src.as_ptr().add(first);
        let bank = h.as_ptr().add(row);
        let mut j = 0;
        while j < taps {
            for k in 0..4 {
                let offset = j + k * 4;
                let mut tap = v128_load(bank.add(offset).cast());
                if BLEND {
                    let next = v128_load(bank.add(taps + offset).cast());
                    tap = f32x4_add(tap, f32x4_mul(f32x4_sub(next, tap), u));
                }
                left[k] = f32x4_add(left[k], f32x4_mul(tap, v128_load(src.add(offset).cast())));
                if STEREO {
                    right[k] = f32x4_add(
                        right[k],
                        f32x4_mul(tap, v128_load(src.add(n + offset).cast())),
                    );
                }
            }
            j += 16;
        }
    }
    (sum(left), if STEREO { sum(right) } else { 0. })
}

#[inline(always)]
fn changing<const STEREO: bool>(s: &State, n: usize, x: f64, width: f64) -> (f32, f32) {
    // An unsigned Q32 index preserves sub-sample timing even at the
    // outermost tap of an eightfold compression. Advance four fractional
    // coordinates in parallel. All four table lookups share the same FIR.
    let half = ((width * s.radius as f64).ceil() as usize).next_multiple_of(8);
    let first = x as usize + 1 - half;
    let taps = 2 * half;
    let step = s.resolution as f64 / width;
    const ONE: f64 = 4294967296.;
    let stride = (step * ONE).round() as u64;
    let mut pos = (((s.h.len() / 2 - 1) as f64 + (first as f64 - x) * step) * ONE).round() as u64;
    let last = pos + stride * (taps - 1) as u64;
    assert!(
        first + taps <= n
            && (!STEREO || s.src.len() >= 2 * n)
            && (last >> 32) + 1 < s.h.len() as u64
    );
    let phase = pos as i32;
    let delta = stride as i32;
    let mut fractions = i32x4(
        phase,
        phase.wrapping_add(delta),
        phase.wrapping_add(delta.wrapping_mul(2)),
        phase.wrapping_add(delta.wrapping_mul(3)),
    );
    let advance = i32x4_splat(delta.wrapping_mul(4));
    let scale = f32x4_splat(1. / ONE as f32);
    let mut left = [f32x4_splat(0.); 4];
    let mut right = left;
    // Ranges are checked for the last sample and both values of
    // the final interpolation pair. Stride is positive.
    unsafe {
        let src = s.src.as_ptr().add(first);
        let table = s.h.as_ptr();
        let mut j = 0;
        while j < taps {
            for k in 0..4 {
                let at = j + k * 4;
                let a = v128_load64_zero(table.add((pos >> 32) as usize).cast());
                pos += stride;
                let a = v128_load64_lane::<1>(a, table.add((pos >> 32) as usize).cast());
                pos += stride;
                let b = v128_load64_zero(table.add((pos >> 32) as usize).cast());
                pos += stride;
                let b = v128_load64_lane::<1>(b, table.add((pos >> 32) as usize).cast());
                pos += stride;
                let low = i32x4_shuffle::<0, 2, 4, 6>(a, b);
                let upper = i32x4_shuffle::<1, 3, 5, 7>(a, b);
                let mix = f32x4_mul(f32x4_convert_u32x4(fractions), scale);
                let tap = f32x4_add(low, f32x4_mul(f32x4_sub(upper, low), mix));
                fractions = i32x4_add(fractions, advance);
                left[k] = f32x4_add(left[k], f32x4_mul(tap, v128_load(src.add(at).cast())));
                if STEREO {
                    right[k] =
                        f32x4_add(right[k], f32x4_mul(tap, v128_load(src.add(n + at).cast())));
                }
            }
            j += 16;
        }
    }
    (
        sum(left) / width as f32,
        if STEREO {
            sum(right) / width as f32
        } else {
            0.
        },
    )
}

fn render<const STEREO: bool>(s: &mut State) {
    let count = s.positions.len();
    let n = s.src.len() / (1 + STEREO as usize);
    for j in 0..count {
        let x = s.positions[j];
        let width = s.widths[j];
        let base = x as usize;
        let (l, r) = if width == 0. {
            let i = x.round() as usize;
            (s.src[i], if STEREO { s.src[n + i] } else { 0. })
        } else if width > 0. {
            s.bank.reset(width, s.radius, s.resolution);
            let q = (x - base as f64) * s.bank.phases as f64;
            let i = q as usize;
            let blend = (q - i as f64) as f32;
            s.bank.ensure(i, &s.h, s.resolution);
            let start = base + 1 - s.bank.taps / 2;
            let row = i * s.bank.taps;
            if blend == 0. {
                dot::<STEREO, false>(s, n, start, row, 0.)
            } else {
                s.bank.ensure(i + 1, &s.h, s.resolution);
                dot::<STEREO, true>(s, n, start, row, blend)
            }
        } else {
            changing::<STEREO>(s, n, x, -width)
        };
        s.out[j] = l;
        if STEREO {
            s.out[count + j] = r;
        }
    }
}
#[no_mangle]
pub fn run(channels: usize) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        if channels == 2 {
            render::<true>(s)
        } else {
            render::<false>(s)
        }
        s.out.as_ptr()
    })
}
