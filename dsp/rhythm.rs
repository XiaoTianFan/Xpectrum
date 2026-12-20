//! Optional acceleration of the inner loops in rhythm.ts. One
//! instance belongs to one reader. Every pointer refers to a region of
//! the workspace laid out at startup by the host.
use std::arch::wasm32::*;
use std::cell::RefCell;

thread_local! {
    static SCRATCH:RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
}
#[no_mangle]
pub fn rhythm_buffer(count: usize) -> *mut f64 {
    SCRATCH.with_borrow_mut(|buf| {
        buf.resize(count, 0.);
        buf.as_mut_ptr()
    })
}
#[inline(always)]
unsafe fn pair(x: *const f32) -> v128 {
    f64x2_promote_low_f32x4(v128_load64_zero(x.cast()))
}

#[no_mangle]
pub unsafe fn fractional(x: *const f32, h: *const f64, y: *mut f32, size: usize, src: *mut f64) {
    // Promote each input only once per grain, including SIMD tail lanes.
    for i in (0..size.next_multiple_of(8) + 48).step_by(2) {
        v128_store(src.add(i).cast(), pair(x.add(i)));
    }
    // Adjacent outputs share coefficients. Keep the accumulation order
    // of the portable renderer, rounding only once on the way to PCM.
    for i in (0..size).step_by(8) {
        let mut sum = [f64x2_splat(0.); 4];
        for j in (0..48).step_by(4) {
            let mut term = [f64x2_splat(0.); 4];
            for k in 0..4 {
                let v = f64x2_splat(*h.add(j + k));
                for p in 0..4 {
                    let part = f64x2_mul(v, v128_load(src.add(i + 2 * p + j + k).cast()));
                    term[p] = if k == 0 {
                        part
                    } else {
                        f64x2_add(term[p], part)
                    };
                }
            }
            for p in 0..4 {
                sum[p] = f64x2_add(sum[p], term[p]);
            }
        }
        for p in 0..4 {
            v128_store64_lane::<0>(f32x4_demote_f64x2_zero(sum[p]), y.add(i + p * 2).cast());
        }
    }
}

// Score neighbouring coarse candidates in parallel. Vary the spacing of
// time probes slightly so an integer period can't hide on their zeros.
#[no_mangle]
pub unsafe fn best_lag(
    x: *const f32,
    y: *const f32,
    center: usize,
    limit: usize,
    step: usize,
    stride: usize,
    channels: usize,
    row: usize,
    n: usize,
    hop: usize,
    scratch: *mut f64,
) -> i32 {
    let count = limit / step + 1;
    let length = count.next_multiple_of(8) + n.div_ceil(step);
    let track = length * step;
    let offsets = scratch.add(track * channels).cast::<usize>();
    let targets = scratch.add(track * channels + hop);
    // After the packed search region, reserve a hop for offsets and
    // one hop per channel for the sampled overlap. The host reserves at
    // least this much regardless of how small the search window is.
    let mut energy = 0.;
    let mut taps = 0;
    for c in 0..channels {
        let mut j = 0;
        taps = 0;
        while j < n {
            if c == 0 {
                *offsets.add(taps) = j % step * length + j / step;
            }
            let v = *y.add(c * row + j) as f64;
            energy += v * v;
            *targets.add(c * hop + taps) = v;
            j += stride + (taps & 1);
            taps += 1;
        }
    }
    if energy < 1e-18 {
        return -1;
    }
    // Test the centre first, then the coarse grid in sample order, then
    // the neighbourhood of the winning lag. Keep ties and accumulation
    // order identical to the portable reader so seeks stay reproducible.
    let score = |at: usize, similarity: f64| {
        let cost = 0.00002 + f64::min(0.055, 0.8 * (1. - similarity));
        similarity - cost * at.abs_diff(center) as f64 / hop as f64
    };
    let single = |at: usize| {
        let (mut cross, mut power) = (0., 0.);
        for c in 0..channels {
            let mut j = 0;
            for t in 0..taps {
                let v = *x.add(c * row + at + j) as f64;
                cross += v * *targets.add(c * hop + t);
                power += v * v;
                j += stride + (t & 1);
            }
        }
        score(at, 2. * cross / (energy + power))
    };
    let mut best = single(center);
    let mut index = center;
    // The search grid is strided. Split it by residue once so neighbouring
    // candidates are a vector load, regardless of the audio sample rate.
    for c in 0..channels {
        for phase in 0..step {
            let target = scratch.add(c * track + phase * length);
            let src = x.add(c * row + phase);
            for j in 0..length {
                *target.add(j) = *src.add(j * step) as f64;
            }
        }
    }
    for i in (0..count).step_by(8) {
        let mut cross = [f64x2_splat(0.); 4];
        let mut power = cross;
        for c in 0..channels {
            let a = scratch.add(c * track + i);
            let b = targets.add(c * hop);
            for t in 0..taps {
                let target = f64x2_splat(*b.add(t));
                let at = a.add(*offsets.add(t));
                for k in 0..4 {
                    let v = v128_load(at.add(2 * k).cast());
                    cross[k] = f64x2_add(cross[k], f64x2_mul(target, v));
                    power[k] = f64x2_add(power[k], f64x2_mul(v, v));
                }
            }
        }
        for k in 0..4 {
            let norm = f64x2_div(
                f64x2_add(cross[k], cross[k]),
                f64x2_add(f64x2_splat(energy), power[k]),
            );
            for (at, value) in [
                (i + 2 * k, f64x2_extract_lane::<0>(norm)),
                (i + 2 * k + 1, f64x2_extract_lane::<1>(norm)),
            ] {
                // The distance penalty cannot increase the score.
                if at < count && value > best {
                    let here = score(at * step, value);
                    if here > best {
                        best = here;
                        index = at * step;
                    }
                }
            }
        }
    }
    for at in index.saturating_sub(step)..=(index + step).min(limit) {
        let value = single(at);
        if value > best {
            best = value;
            index = at;
        }
    }
    index as i32
}

// Perform the power-compensated crossfade in double precision. The
// energy order and rounding point match the portable implementation.
#[no_mangle]
pub unsafe fn rhythm_blend(
    tail: *mut f32,
    fresh: *const f32,
    segment: *mut f32,
    mix: *const f64,
    channels: usize,
    row: usize,
    n: usize,
    hop: usize,
) {
    let (mut xx, mut yy, mut xy) = (0., 0., 0.);
    for c in 0..channels {
        let x = tail.add(c * row);
        let y = fresh.add(c * row);
        for j in 0..n {
            let a = *x.add(j) as f64;
            let b = *y.add(j) as f64;
            xx += a * a;
            yy += b * b;
            xy += a * b;
        }
    }
    let factor = 4. * ((xx * yy).sqrt() - xy.max(0.)).max(0.) / (xx + yy + 1e-30);
    let one = f64x2_splat(1.);
    let f = f64x2_splat(factor);
    for j in (0..n & !1).step_by(2) {
        let w = v128_load(mix.add(j).cast());
        let t = f64x2_mul(f64x2_mul(f, w), f64x2_sub(one, w));
        let gain = f64x2_div(one, f64x2_sqrt(f64x2_sub(one, t)));
        for c in 0..channels {
            let i = c * row + j;
            let a = pair(tail.add(i));
            let b = pair(fresh.add(i));
            let z = f64x2_mul(f64x2_add(a, f64x2_mul(f64x2_sub(b, a), w)), gain);
            v128_store64_lane::<0>(f32x4_demote_f64x2_zero(z), segment.add(i).cast());
        }
    }
    if n % 2 != 0 {
        let w = *mix.add(n - 1);
        let gain = 1. / (1. - factor * w * (1. - w)).sqrt();
        for c in 0..channels {
            let i = c * row + n - 1;
            let a = *tail.add(i) as f64;
            let b = *fresh.add(i) as f64;
            *segment.add(i) = ((a + (b - a) * w) * gain) as f32;
        }
    }
    for c in 0..channels {
        std::ptr::copy_nonoverlapping(fresh.add(c * row + n), tail.add(c * row), hop);
    }
}
