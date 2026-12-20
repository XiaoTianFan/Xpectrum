//! Offline true-peak detector. Four adjacent output times per SIMD lane
//! group, reusing each coefficient across 16 samples. The caller supplies
//! exactly the same polyphase filters and edge padding as the JS fallback.
use std::arch::wasm32::*;

const MAX: usize = 16384;
const TAPS: usize = 144;
const PHASES: usize = 96;
static mut INPUT: [f32; MAX + TAPS] = [0.; MAX + TAPS];
static mut DETAIL: [f32; MAX] = [0.; MAX];
static mut OMIT: [u8; MAX / 16] = [0; MAX / 16];
static mut OUTPUT: [f32; MAX / 16] = [0.; MAX / 16];
static mut SKIP: [u8; PHASES] = [0; PHASES];
static mut COEFF: [f32; PHASES * TAPS] = [0.; PHASES * TAPS];

#[no_mangle]
pub fn input() -> *mut f32 {
    std::ptr::addr_of_mut!(INPUT).cast()
}
#[no_mangle]
pub fn skip() -> *mut u8 {
    std::ptr::addr_of_mut!(OMIT).cast()
}
#[no_mangle]
pub fn detail() -> *mut f32 {
    std::ptr::addr_of_mut!(DETAIL).cast()
}
#[no_mangle]
pub fn output() -> *mut f32 {
    std::ptr::addr_of_mut!(OUTPUT).cast()
}
#[no_mangle]
pub fn filters() -> *mut f32 {
    std::ptr::addr_of_mut!(COEFF).cast()
}

#[no_mangle]
pub fn padding() -> *mut u8 {
    std::ptr::addr_of_mut!(SKIP).cast()
}
#[no_mangle]
pub unsafe fn detect(bins: usize, phases: usize) {
    assert!(bins <= MAX / 16 && phases <= PHASES);
    for b in 0..bins {
        if *skip().add(b) != 0 {
            continue;
        }
        let x = input().add(16 * b);
        let mut m = f32x4_splat(0.);
        let mut n = m;
        let mut o = m;
        let mut q = m;
        for p in 0..phases {
            let kernel = filters().add(p * TAPS);
            let mut a = f32x4_splat(0.);
            let mut c = a;
            let mut d = a;
            let mut e = a;
            let skip = (*padding().add(p) as usize).min(TAPS / 2);
            for j in skip..TAPS - skip {
                let h = f32x4_splat(*kernel.add(j));
                a = f32x4_add(a, f32x4_mul(h, v128_load(x.add(j).cast())));
                c = f32x4_add(c, f32x4_mul(h, v128_load(x.add(j + 4).cast())));
                d = f32x4_add(d, f32x4_mul(h, v128_load(x.add(j + 8).cast())));
                e = f32x4_add(e, f32x4_mul(h, v128_load(x.add(j + 12).cast())));
            }
            m = f32x4_pmax(m, f32x4_abs(a));
            n = f32x4_pmax(n, f32x4_abs(c));
            o = f32x4_pmax(o, f32x4_abs(d));
            q = f32x4_pmax(q, f32x4_abs(e));
        }
        let out = detail().add(16 * b);
        v128_store(out.cast(), m);
        v128_store(out.add(4).cast(), n);
        v128_store(out.add(8).cast(), o);
        v128_store(out.add(12).cast(), q);
        let peak = f32x4_pmax(f32x4_pmax(m, n), f32x4_pmax(o, q));
        let hi = f32x4_extract_lane::<2>(peak).max(f32x4_extract_lane::<3>(peak));
        let lo = f32x4_extract_lane::<0>(peak).max(f32x4_extract_lane::<1>(peak));
        *output().add(b) = lo.max(hi);
    }
}
