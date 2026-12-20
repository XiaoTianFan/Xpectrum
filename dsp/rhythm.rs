//! Optional acceleration of the two inner loops in rhythm.ts. One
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
pub unsafe fn fractional(x: *const f32, h: *const f64, y: *mut f32, size: usize) {
    // Adjacent outputs share coefficients. Keep the accumulation order
    // of the portable renderer, rounding only once on the way to PCM.
    for i in (0..size).step_by(8) {
        let mut sum = [f64x2_splat(0.); 4];
        for j in (0..48).step_by(4) {
            let mut term = [f64x2_splat(0.); 4];
            for k in 0..4 {
                let v = f64x2_splat(*h.add(j + k));
                for p in 0..4 {
                    let part = f64x2_mul(v, pair(x.add(i + 2 * p + j + k)));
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
pub unsafe fn similarities(
    x: *const f32,
    y: *const f32,
    result: *mut f64,
    count: usize,
    step: usize,
    stride: usize,
    channels: usize,
    row: usize,
    n: usize,
    energy: f64,
) {
    for i in (0..count).step_by(4) {
        let mut cross = [f64x2_splat(0.); 2];
        let mut power = cross;
        for c in 0..channels {
            let a = x.add(c * row + i * step);
            let b = y.add(c * row);
            let mut j = 0;
            let mut alt = 0;
            while j < n {
                let target = f64x2_splat(*b.add(j) as f64);
                for k in 0..2 {
                    let left = a.add(j + 2 * k * step);
                    let v = f64x2(*left as f64, *left.add(step) as f64);
                    cross[k] = f64x2_add(cross[k], f64x2_mul(target, v));
                    power[k] = f64x2_add(power[k], f64x2_mul(v, v));
                }
                j += stride + alt;
                alt ^= 1;
            }
        }
        for k in 0..2 {
            let norm = f64x2_div(
                f64x2_add(cross[k], cross[k]),
                f64x2_add(f64x2_splat(energy), power[k]),
            );
            v128_store(result.add(i + 2 * k).cast(), norm);
        }
    }
}
