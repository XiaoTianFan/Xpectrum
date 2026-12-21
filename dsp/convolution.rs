//! One stereo pair or two independent real signals per complex FFT.
//! Forward decimation in frequency and inverse decimation in time keep
//! the spectrum in bit-reversed order. Store each stage's twiddles in
//! consecutive pairs for SIMD. No per-block permutations or allocations.
use std::arch::wasm32::*;
use std::f64::consts::PI;

thread_local! {
    // Real, imaginary, real coefficient, cosine, sine, optional imaginary coefficient.
    static PLAN: std::cell::RefCell<(usize, Vec<f64>)> = const { std::cell::RefCell::new((0, Vec::new())) };
}

#[no_mangle]
pub fn allocate(n: usize, complex: bool) -> *mut f64 {
    assert!(n >= 4 && n <= 1 << 18 && n.is_power_of_two());
    PLAN.with_borrow_mut(|(size, v)| {
        *size = n;
        v.resize(if complex { 6 * n } else { 5 * n }, 0.);
        v[..2 * n].fill(0.);
        v.as_mut_ptr()
    })
}

#[inline(always)]
unsafe fn get(x: *const f64, j: usize) -> v128 {
    v128_load(x.add(j).cast())
}
#[inline(always)]
unsafe fn put(x: *mut f64, j: usize, value: v128) {
    v128_store(x.add(j).cast(), value);
}

// The single plan owns all transform planes. Every stage h is a power of
// two >= 2, so a full vector at b + j + h is always within the block.
unsafe fn transform<const REVERSE: bool>(p: *mut f64, n: usize) {
    let i = p.add(n);
    let c = p.add(n * 3);
    let s = p.add(n * 4);
    let mut h = if REVERSE { 2 } else { n / 2 };
    while h >= 2 && h < n {
        let mut b = 0;
        while b < n {
            for j in (0..h).step_by(2) {
                let a = b + j;
                let z = a + h;
                let x = get(p, a);
                let y = get(i, a);
                let u = get(p, z);
                let v = get(i, z);
                let cos = get(c, h + j);
                let sin = get(s, h + j);
                if REVERSE {
                    let r = f64x2_sub(f64x2_mul(cos, u), f64x2_mul(sin, v));
                    let q = f64x2_add(f64x2_mul(cos, v), f64x2_mul(sin, u));
                    put(p, a, f64x2_add(x, r));
                    put(i, a, f64x2_add(y, q));
                    put(p, z, f64x2_sub(x, r));
                    put(i, z, f64x2_sub(y, q));
                } else {
                    let r = f64x2_sub(x, u);
                    let q = f64x2_sub(y, v);
                    put(p, a, f64x2_add(x, u));
                    put(i, a, f64x2_add(y, v));
                    put(p, z, f64x2_add(f64x2_mul(cos, r), f64x2_mul(sin, q)));
                    put(i, z, f64x2_sub(f64x2_mul(cos, q), f64x2_mul(sin, r)));
                }
            }
            b += 2 * h;
        }
        if REVERSE {
            h *= 2;
        } else {
            h /= 2;
        }
    }
}

#[no_mangle]
pub fn prepare(mode: u32) {
    PLAN.with_borrow_mut(|(size, v)| {
        let n = *size;
        assert!(n >= 4 && (mode < 2 || v.len() == 6 * n));
        let mut h = 2;
        while h < n {
            for j in 0..h {
                let (sin, cos) = (PI * j as f64 / h as f64).sin_cos();
                v[3 * n + h + j] = cos;
                v[4 * n + h + j] = sin;
            }
            h *= 2;
        }
        unsafe { transform::<false>(v.as_mut_ptr(), n) };
        let base = if mode == 1 { n } else { 0 };
        for j in 0..n {
            v[2 * n + j] = v[base + j] * (2. / n as f64);
            if mode == 2 {
                v[5 * n + j] = v[n + j] * (2. / n as f64);
            }
        }
    })
}

#[inline(always)]
fn combine(a: v128, w: v128) -> v128 {
    // Fuse the last forward butterfly, bin multiply and first inverse
    // butterfly. The coefficient pair stores half-sum and half-difference.
    f64x2_add(
        f64x2_mul(a, i64x2_shuffle::<0, 0>(w, w)),
        f64x2_mul(i64x2_shuffle::<1, 0>(a, a), i64x2_shuffle::<1, 1>(w, w)),
    )
}

#[no_mangle]
pub fn run(mode: u32) {
    PLAN.with_borrow_mut(|(size, v)| unsafe {
        let n = *size;
        assert!(n >= 4 && (mode < 2 || v.len() == 6 * n));
        let r = v.as_mut_ptr();
        let i = r.add(n);
        let coeff = i.add(n);
        transform::<false>(r, n);
        for j in (0..n).step_by(2) {
            let w = get(coeff, j);
            let x = combine(get(r, j), w);
            let y = combine(get(i, j), w);
            if mode == 2 {
                // A causal response needs both quadratures. Convolving
                // (L + iR) with a real impulse still keeps L/R independent.
                let q = get(r.add(5 * n), j);
                let u = combine(get(r, j), q);
                let z = combine(get(i, j), q);
                put(r, j, f64x2_sub(x, z));
                put(i, j, f64x2_add(y, u));
            } else if mode == 1 {
                put(r, j, f64x2_neg(y));
                put(i, j, x);
            } else {
                put(r, j, x);
                put(i, j, y);
            }
        }
        transform::<true>(r, n);
    });
}

// The low-frequency EQ correction runs at 1/d of the track rate.
// Share one padded block between analysis and synthesis, independent
// of the duration. Each FIR has 32 taps per phase.
const BLOCK: usize = 32768;
const WIDTH: usize = 32 * 512;
static mut WEIGHTS: [f64; WIDTH] = [0.; WIDTH];
static mut SOURCE: [f64; BLOCK + WIDTH] = [0.; BLOCK + WIDTH];
static mut TARGET: [f64; BLOCK] = [0.; BLOCK];
#[no_mangle]
pub fn weights() -> *mut f64 {
    std::ptr::addr_of_mut!(WEIGHTS).cast()
}
#[no_mangle]
pub fn source() -> *mut f64 {
    std::ptr::addr_of_mut!(SOURCE).cast()
}
#[no_mangle]
pub fn target() -> *mut f64 {
    std::ptr::addr_of_mut!(TARGET).cast()
}

#[no_mangle]
pub unsafe fn down(d: usize, count: usize) {
    assert!(d.is_power_of_two() && (4..=512).contains(&d) && count <= BLOCK / d);
    let x = source();
    for j in 0..count {
        let mut acc = [f64x2_splat(0.); 4];
        for k in (0..32 * d).step_by(8) {
            for m in 0..4 {
                let tap = k + 2 * m;
                acc[m] = f64x2_add(acc[m], f64x2_mul(get(weights(), tap), get(x, j * d + tap)));
            }
        }
        let y = f64x2_add(f64x2_add(acc[0], acc[1]), f64x2_add(acc[2], acc[3]));
        *target().add(j) = (f64x2_extract_lane::<0>(y) + f64x2_extract_lane::<1>(y)) / (d as f64);
    }
}

#[no_mangle]
pub unsafe fn up(d: usize, count: usize) {
    assert!(d.is_power_of_two() && (4..=512).contains(&d) && count <= BLOCK / d);
    for j in 0..count {
        for p in (0..d).step_by(4) {
            let mut a = f64x2_splat(0.);
            let mut b = a;
            for k in 0..32 {
                let x = f64x2_splat(*source().add(j + 32 - k));
                a = f64x2_add(a, f64x2_mul(x, get(weights(), p + k * d)));
                b = f64x2_add(b, f64x2_mul(x, get(weights(), p + k * d + 2)));
            }
            put(target(), j * d + p, a);
            put(target(), j * d + p + 2, b);
        }
    }
}
