//! Polyphase FIRs for the offline clipper and coloration chain. The caller
//! supplies identical kernels and padded samples to both implementations.
use std::arch::wasm32::*;

const BLOCK: usize = 4096;
const UP: usize = 48;
const DOWN: usize = 80;
const WIDTH: usize = BLOCK + DOWN;
static mut SOURCE: [f32; WIDTH + UP] = [0.; WIDTH + UP];
static mut PHASES: [f32; WIDTH * 4] = [0.; WIDTH * 4];
static mut RESULT: [f32; BLOCK] = [0.; BLOCK];
static mut FILTER: [f32; 3 * UP + 4 * DOWN] = [0.; 3 * UP + 4 * DOWN];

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

// Sixteen consecutive samples per coefficient load. Independent sums
// across phases limit rounding error during decimation.
#[inline(always)]
unsafe fn convolve<const N: usize>(x: *const f32, h: *const f32) -> [v128; 4] {
    let mut z = [f32x4_splat(0.); 4];
    for j in 0..N {
        let weight = f32x4_splat(*h.add(j));
        for (k, v) in z.iter_mut().enumerate() {
            *v = f32x4_add(*v, f32x4_mul(weight, v128_load(x.add(j + 4 * k).cast())));
        }
    }
    z
}

#[no_mangle]
pub unsafe fn expand(n: usize) {
    assert!(n <= BLOCK);
    std::ptr::copy_nonoverlapping(input().add(UP / 2), phases(), n + DOWN);
    for p in 0..3 {
        let to = phases().add((p + 1) * WIDTH);
        let filter = kernels().add(p * UP);
        for j in (0..n + DOWN).step_by(16) {
            let z = convolve::<UP>(input().add(j + 1), filter);
            for k in 0..4 {
                v128_store(to.add(j + 4 * k).cast(), z[k]);
            }
        }
    }
}

#[no_mangle]
pub unsafe fn reduce(n: usize) {
    assert!(n <= BLOCK);
    for j in (0..n).step_by(16) {
        let mut sum = [f32x4_splat(0.); 4];
        for p in 0..4 {
            let z = convolve::<DOWN>(
                phases().add(p * WIDTH + j),
                kernels().add(3 * UP + p * DOWN),
            );
            for k in 0..4 {
                sum[k] = f32x4_add(sum[k], z[k]);
            }
        }
        for k in 0..4 {
            v128_store(
                output().add(j + 4 * k).cast(),
                f32x4_mul(sum[k], f32x4_splat(0.25)),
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
