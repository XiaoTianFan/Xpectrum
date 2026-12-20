//! Polyphase FIRs for the offline clipper and coloration chain. The caller
//! supplies identical kernels and padded samples to both implementations.
use std::arch::wasm32::*;

const BLOCK: usize = 4096;
const UP: usize = 160;
const DOWN: usize = 80;
const WIDTH: usize = BLOCK + DOWN;
static mut SOURCE: [f32; WIDTH + UP] = [0.; WIDTH + UP];
static mut PHASES: [f32; WIDTH * 4] = [0.; WIDTH * 4];
static mut RESULT: [f32; BLOCK] = [0.; BLOCK];
static mut FILTER: [f32; UP + 4 * DOWN] = [0.; UP + 4 * DOWN];

#[no_mangle]
pub fn input() -> *mut f32 {
    std::ptr::addr_of_mut!(SOURCE).cast()
}
#[no_mangle]
pub fn phases() -> *mut f32 {
    std::ptr::addr_of_mut!(PHASES).cast()
}
#[no_mangle]
pub fn output() -> *mut f32 {
    std::ptr::addr_of_mut!(RESULT).cast()
}
#[no_mangle]
pub fn kernels() -> *mut f32 {
    std::ptr::addr_of_mut!(FILTER).cast()
}

static mut HALVES: [f32; WIDTH + 16] = [0.; WIDTH + 16];

#[no_mangle]
pub unsafe fn expand(n: usize) {
    assert!(n <= BLOCK);
    let half = std::ptr::addr_of_mut!(HALVES).cast::<f32>();
    // Only the first doubling needs a long reconstruction filter. The
    // signal now occupies at most half the band, leaving ample room for
    // a short symmetric interpolator at the two quarter positions.
    for j in (0..n + DOWN + 16).step_by(16) {
        let z = pairs::<{ UP / 2 - 8 }>(input().add(j + 1), input().add(j + UP - 16), kernels());
        for k in 0..4 {
            v128_store(half.add(j + 4 * k).cast(), z[k]);
        }
    }
    let dry = input().add(UP / 2);
    let wet = half.add(8);
    std::ptr::copy_nonoverlapping(dry, phases(), n + DOWN);
    std::ptr::copy_nonoverlapping(wet, phases().add(2 * WIDTH), n + DOWN);
    for j in (0..n + DOWN).step_by(8) {
        let mut left = [f32x4_splat(0.); 2];
        let mut right = left;
        for i in 0..8 {
            let a = f32x4_splat(*kernels().add(UP - 16 + 2 * i));
            let b = f32x4_splat(*kernels().add(UP - 15 + 2 * i));
            for k in 0..2 {
                let x = dry.add(j + 4 * k);
                let y = wet.add(j + 4 * k);
                let lo = v128_load(x.sub(i).cast());
                let hi = v128_load(x.add(i + 1).cast());
                let before = v128_load(y.sub(i).cast());
                let after = v128_load(y.add(i).cast());
                left[k] = f32x4_add(left[k], f32x4_mul(a, f32x4_add(lo, after)));
                left[k] = f32x4_add(
                    left[k],
                    f32x4_mul(b, f32x4_add(hi, v128_load(y.sub(i + 1).cast()))),
                );
                right[k] = f32x4_add(right[k], f32x4_mul(a, f32x4_add(before, hi)));
                right[k] = f32x4_add(
                    right[k],
                    f32x4_mul(b, f32x4_add(lo, v128_load(y.add(i + 1).cast()))),
                );
            }
        }
        for k in 0..2 {
            v128_store(phases().add(WIDTH + j + 4 * k).cast(), left[k]);
            v128_store(phases().add(3 * WIDTH + j + 4 * k).cast(), right[k]);
        }
    }
}
// Phase 2 is symmetric. Phases 1 and 3 are mirror images. Phase 0
// has its centre on an integer sample with a single unpaired outer tap.
#[inline(always)]
unsafe fn pairs<const COUNT: usize>(a: *const f32, b: *const f32, h: *const f32) -> [v128; 4] {
    let mut z = [f32x4_splat(0.); 4];
    for j in 0..COUNT {
        let weight = f32x4_splat(*h.add(j));
        for (k, v) in z.iter_mut().enumerate() {
            let x = v128_load(a.add(j + 4 * k).cast());
            let y = v128_load(b.sub(j).add(4 * k).cast());
            *v = f32x4_add(*v, f32x4_mul(weight, f32x4_add(x, y)));
        }
    }
    z
}

#[no_mangle]
pub unsafe fn reduce(n: usize) {
    assert!(n <= BLOCK);
    let h = kernels().add(UP);
    for j in (0..n).step_by(16) {
        let src = phases().add(j);
        let mid = DOWN / 2;
        let a = pairs::<{ DOWN / 2 - 1 }>(src.add(1), src.add(DOWN - 1), h.add(1));
        let b = pairs::<DOWN>(src.add(WIDTH), src.add(3 * WIDTH + DOWN - 1), h.add(DOWN));
        let c = pairs::<{ DOWN / 2 }>(
            src.add(2 * WIDTH),
            src.add(2 * WIDTH + DOWN - 1),
            h.add(2 * DOWN),
        );
        for k in 0..4 {
            let first = f32x4_mul(f32x4_splat(*h), v128_load(src.add(4 * k).cast()));
            let center = f32x4_mul(
                f32x4_splat(*h.add(mid)),
                v128_load(src.add(mid + 4 * k).cast()),
            );
            let sum = f32x4_add(
                f32x4_add(first, center),
                f32x4_add(f32x4_add(a[k], c[k]), b[k]),
            );
            v128_store(
                output().add(j + 4 * k).cast(),
                f32x4_mul(sum, f32x4_splat(0.25)),
            );
        }
    }
}

// Optional extra half-band stages for high drive. The two ping-pong
// buffers are reused regardless of the recording's length.
static mut EVEN: [f32; 64 * WIDTH] = [0.; 64 * WIDTH];
static mut ODD: [f32; 32 * WIDTH] = [0.; 32 * WIDTH];
static mut MID: [f32; 8] = [0.; 8];
#[no_mangle]
pub fn mid() -> *mut f32 {
    std::ptr::addr_of_mut!(MID).cast()
}

#[inline(always)]
unsafe fn alternate(src: *const f32) -> v128 {
    let a = v128_load(src.cast());
    let b = v128_load(src.add(4).cast());
    i32x4_shuffle::<0, 2, 4, 6>(a, b)
}

// Subtract a split multiple of pi to place the argument in [-pi/2,pi/2].
// The omitted Taylor term there is below 6e-8. At extraordinary floating
// levels use scalar range reduction instead of losing significant bits.
#[inline(always)]
fn sin4(x: v128) -> v128 {
    if v128_any_true(f32x4_gt(f32x4_abs(x), f32x4_splat(1024.))) {
        return f32x4(
            f32x4_extract_lane::<0>(x).sin(),
            f32x4_extract_lane::<1>(x).sin(),
            f32x4_extract_lane::<2>(x).sin(),
            f32x4_extract_lane::<3>(x).sin(),
        );
    }
    let n = f32x4_nearest(f32x4_mul(x, f32x4_splat(std::f32::consts::FRAC_1_PI)));
    let sign = i32x4_shl(i32x4_trunc_sat_f32x4(n), 31);
    let t = f32x4_sub(x, f32x4_mul(n, f32x4_splat(3.140625)));
    let t = f32x4_sub(t, f32x4_mul(n, f32x4_splat(0.00096765359)));
    let z = f32x4_mul(t, t);
    let mut p = f32x4_splat(-1. / 39916800.);
    for coefficient in [1. / 362880., -1. / 5040., 1. / 120., -1. / 6., 1.] {
        p = f32x4_add(f32x4_mul(p, z), f32x4_splat(coefficient));
    }
    v128_xor(f32x4_mul(t, p), sign)
}

#[no_mangle]
pub unsafe fn cascade(n: usize, depth: usize) -> *mut f32 {
    assert!(n <= BLOCK - 16 && depth <= 4);
    let count = n + DOWN + 16;
    let mut src = std::ptr::addr_of_mut!(EVEN).cast::<f32>();
    let mut dst = std::ptr::addr_of_mut!(ODD).cast::<f32>();
    for j in 0..count {
        for p in 0..4 {
            *src.add(4 * j + p) = *phases().add(p * WIDTH + j);
        }
    }
    for stage in 0..depth {
        let size = 4 * count << stage;
        for j in (8..size - 8).step_by(4) {
            let mut half = f32x4_splat(0.);
            for k in 0..8 {
                let pair = f32x4_add(
                    v128_load(src.add(j - k).cast()),
                    v128_load(src.add(j + k + 1).cast()),
                );
                half = f32x4_add(half, f32x4_mul(pair, f32x4_splat(*mid().add(k))));
            }
            let a = v128_load(src.add(j).cast());
            v128_store(dst.add(2 * j).cast(), i32x4_shuffle::<0, 4, 1, 5>(a, half));
            v128_store(
                dst.add(2 * j + 4).cast(),
                i32x4_shuffle::<2, 6, 3, 7>(a, half),
            );
        }
        std::mem::swap(&mut src, &mut dst);
    }
    src
}

#[no_mangle]
pub unsafe fn collapse(n: usize, depth: usize, fold: f32) {
    assert!(n <= BLOCK - 16 && depth <= 4);
    let count = n + DOWN + 16;
    let mut src = std::ptr::addr_of_mut!(EVEN).cast::<f32>();
    let mut dst = std::ptr::addr_of_mut!(ODD).cast::<f32>();
    if depth % 2 != 0 {
        std::mem::swap(&mut src, &mut dst);
    }
    if fold > 1. {
        let trim = f32x4_splat(1. / fold.sqrt());
        let mix = f32x4_splat(1. - 1. / fold);
        for i in (0..4 * count << depth).step_by(4) {
            let x = v128_load(src.add(i).cast());
            let wet = f32x4_mul(trim, sin4(f32x4_mul(x, f32x4_splat(fold))));
            v128_store(src.add(i).cast(), f32x4_mul(mix, f32x4_sub(wet, x)));
        }
    }
    for stage in (0..depth).rev() {
        let size = 4 * count << stage;
        for j in (8..size - 8).step_by(4) {
            let mut half = alternate(src.add(2 * j));
            for k in 0..8 {
                let offset = 2 * k + 1;
                let pair = f32x4_add(
                    alternate(src.add(2 * j - offset)),
                    alternate(src.add(2 * j + offset)),
                );
                half = f32x4_add(half, f32x4_mul(pair, f32x4_splat(*mid().add(k))));
            }
            v128_store(dst.add(j).cast(), f32x4_mul(half, f32x4_splat(0.5)));
        }
        std::mem::swap(&mut src, &mut dst);
    }
    for j in 0..n + DOWN {
        for p in 0..4 {
            *phases().add(p * WIDTH + j) = *src.add(4 * (j + 8) + p);
        }
    }
}
// Ten levels of Lambert's continued fraction for tanh on [-1.25, 1.25].
// Four double-angle steps extend it to [-20,20]. Carry a numerator and a
// denominator so the inner loop needs only one division. Double precision
// is important when cancelling the DC offset of the asymmetric curves.
#[inline(always)]
fn tanh2(x: v128) -> v128 {
    let t = f64x2_mul(
        f64x2_splat(1. / 16.),
        f64x2_pmax(f64x2_splat(-20.), f64x2_pmin(f64x2_splat(20.), x)),
    );
    let r = f64x2_mul(t, t);
    let mut n = f64x2_splat(55.);
    for c in [25740., 2837835., 91891800., 654729075.] {
        n = f64x2_add(f64x2_splat(c), f64x2_mul(n, r));
    }
    n = f64x2_mul(n, t);
    let mut d = f64x2_add(f64x2_splat(1485.), r);
    for c in [315315., 18918900., 310134825., 654729075.] {
        d = f64x2_add(f64x2_splat(c), f64x2_mul(d, r));
    }
    for _ in 0..4 {
        let next = f64x2_mul(f64x2_add(n, n), d);
        d = f64x2_add(f64x2_mul(n, n), f64x2_mul(d, d));
        n = next;
    }
    f64x2_div(n, d)
}

#[inline(always)]
fn transfer<const MODE: usize>(x: v128, gain: v128, mix: v128, trim: v128) -> v128 {
    let v = f64x2_mul(x, gain);
    let one = f64x2_splat(1.);
    if MODE >= 6 {
        let square = f64x2_mul(v, v);
        let envelope = f64x2_div(square, f64x2_add(one, square));
        let partials = match MODE {
            6 => one,
            7 => v,
            _ => f64x2_add(one, v),
        };
        return f64x2_mul(mix, f64x2_mul(envelope, partials));
    }
    let curved = match MODE {
        0 => f64x2_div(v, f64x2_sqrt(f64x2_add(one, f64x2_mul(v, v)))),
        1 => f64x2_sub(
            tanh2(f64x2_add(v, f64x2_splat(0.4))),
            tanh2(f64x2_splat(0.4)),
        ),
        2 => tanh2(v),
        3 => f64x2_pmax(f64x2_splat(-1.), f64x2_pmin(one, v)),
        4 => {
            let neg = f64x2_lt(v, f64x2_splat(0.));
            let a = f64x2_splat(0.55);
            let arg = v128_bitselect(f64x2_div(v, a), v, neg);
            let value = tanh2(arg);
            v128_bitselect(f64x2_mul(value, a), value, neg)
        }
        _ => unreachable!(),
    };
    f64x2_mul(mix, f64x2_sub(f64x2_mul(trim, curved), x))
}

unsafe fn shape<const MODE: usize>(src: *mut f32, len: usize, gain: f64, mix: f64, trim: f64) {
    let g = f64x2_splat(gain);
    let m = f64x2_splat(mix);
    let t = f64x2_splat(trim);
    for i in (0..len).step_by(4) {
        let x = v128_load(src.add(i).cast());
        let lo = transfer::<MODE>(f64x2_promote_low_f32x4(x), g, m, t);
        let hi = transfer::<MODE>(
            f64x2_promote_low_f32x4(i32x4_shuffle::<2, 3, 2, 3>(x, x)),
            g,
            m,
            t,
        );
        v128_store(
            src.add(i).cast(),
            i32x4_shuffle::<0, 1, 4, 5>(f32x4_demote_f64x2_zero(lo), f32x4_demote_f64x2_zero(hi)),
        );
    }
}

// One call per block. Match Curve in oversample.ts. MODE=5 (Wavefold)
// uses four-wide sine evaluation in collapse for the deepest cascades.
#[no_mangle]
pub unsafe fn shape_curve(n: usize, depth: usize, mode: usize, gain: f64, mix: f64, trim: f64) {
    assert!(n <= BLOCK && depth <= 4 && (depth == 0 || n <= BLOCK - 16));
    let run = |src: *mut f32, size: usize| match mode {
        0 => shape::<0>(src, size, gain, mix, trim),
        1 => shape::<1>(src, size, gain, mix, trim),
        2 => shape::<2>(src, size, gain, mix, trim),
        3 => shape::<3>(src, size, gain, mix, trim),
        4 => shape::<4>(src, size, gain, mix, trim),
        6 => shape::<6>(src, size, gain, mix, trim),
        7 => shape::<7>(src, size, gain, mix, trim),
        8 => shape::<8>(src, size, gain, mix, trim),
        _ => unreachable!(),
    };
    if depth == 0 {
        for p in 0..4 {
            run(phases().add(p * WIDTH), n + DOWN)
        }
    } else {
        let src = if depth % 2 == 0 {
            std::ptr::addr_of_mut!(EVEN).cast::<f32>()
        } else {
            std::ptr::addr_of_mut!(ODD).cast::<f32>()
        };
        run(src, (4 * (n + DOWN + 16)) << depth);
    }
}

// Keep 16x processing local to possible overs. The output scratch holds
// the largest reduction ratio in each original sample interval until
// reduce() replaces it with the filtered excess.
#[no_mangle]
pub unsafe fn clip_excess(n: usize, onset: f64, ceiling: f64) -> bool {
    let fine = cascade(n, 2);
    let width = ceiling - onset;
    let mut affected = false;
    let limit = f32x4_splat((onset * 0.9999999) as f32);
    let skip = DOWN / 2 + 8;
    for j in 0..n + DOWN + 16 {
        let frame = fine.add(j * 16);
        let mut top = f32x4_splat(0.);
        for k in 0..4 {
            top = f32x4_pmax(top, f32x4_abs(v128_load(frame.add(4 * k).cast())));
        }
        let mut peak = 0.0_f64;
        if v128_any_true(f32x4_gt(top, limit)) {
            for k in 0..16 {
                let v = *frame.add(k) as f64;
                let a = v.abs();
                if a <= onset {
                    *frame.add(k) = 0.;
                    continue;
                }
                let cut = if a >= ceiling + width {
                    a - ceiling
                } else {
                    (a - onset) * (a - onset) / (4. * width)
                };
                *frame.add(k) = cut.copysign(v) as f32;
                peak = peak.max(a / (a - cut));
                affected = true;
            }
        } else {
            for k in 0..4 {
                v128_store(frame.add(4 * k).cast(), f32x4_splat(0.));
            }
        }
        if j >= skip && j < skip + n {
            *output().add(j - skip) = peak as f32;
        }
    }
    if affected {
        collapse(n, 2, 0.);
    }
    affected
}
