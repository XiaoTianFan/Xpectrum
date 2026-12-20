//! Four consecutive time frames per SIMD vector. Input is conjugated
//! for inverse transforms, and written in bit-reversed order by the caller.
#[cfg(not(target_feature = "simd128"))]
use super::lanes::*;
#[cfg(target_feature = "simd128")]
use std::arch::wasm32::*;
use std::f64::consts::{PI, TAU};
#[derive(Clone, Copy)]
pub struct C {
    pub a: v128,
    pub b: v128,
}
pub fn zero() -> C {
    C {
        a: f32x4_splat(0.),
        b: f32x4_splat(0.),
    }
}
pub fn lanes(x: v128) -> [f32; 4] {
    [
        f32x4_extract_lane::<0>(x),
        f32x4_extract_lane::<1>(x),
        f32x4_extract_lane::<2>(x),
        f32x4_extract_lane::<3>(x),
    ]
}
pub fn power(r: v128, i: v128) -> v128 {
    f32x4_add(f32x4_mul(r, r), f32x4_mul(i, i))
}

impl C {
    #[inline(always)]
    pub fn mul(self, (r, i): (f32, f32)) -> Self {
        let a = f32x4_splat(r);
        let b = f32x4_splat(i);
        Self {
            a: f32x4_sub(f32x4_mul(self.a, a), f32x4_mul(self.b, b)),
            b: f32x4_add(f32x4_mul(self.b, a), f32x4_mul(self.a, b)),
        }
    }
    #[inline(always)]
    pub fn add(self, x: Self) -> Self {
        Self {
            a: f32x4_add(self.a, x.a),
            b: f32x4_add(self.b, x.b),
        }
    }
    #[inline(always)]
    fn sub(self, x: Self) -> Self {
        Self {
            a: f32x4_sub(self.a, x.a),
            b: f32x4_sub(self.b, x.b),
        }
    }
}
pub struct Plan {
    pub n: usize,
    pub reverse: Vec<usize>,
    pub window: Vec<f32>,
    roots: Vec<(f32, f32)>,
}
impl Plan {
    pub fn new(n: usize) -> Self {
        assert!(n.is_power_of_two() && (64..=16384).contains(&n));
        Self {
            n,
            reverse: (0..n)
                .map(|j| j.reverse_bits() >> (usize::BITS - n.ilog2()))
                .collect(),
            window: (0..n)
                .map(|j| (PI * j as f64 / n as f64).sin() as f32)
                .collect(),
            roots: (0..3 * n / 4)
                .map(|j| {
                    let a = -TAU * j as f64 / n as f64;
                    (a.cos() as f32, a.sin() as f32)
                })
                .collect(),
        }
    }

    #[inline(always)]
    fn radix4<const Q: usize>(&self, x: &mut [C]) {
        let step = self.n / (4 * Q);
        for block in x.chunks_exact_mut(4 * Q) {
            for j in 0..Q {
                let k = j * step;
                let a = block[j];
                let mut b = block[j + Q];
                let mut c = block[j + 2 * Q];
                let mut d = block[j + 3 * Q];
                if Q > 1 {
                    b = b.mul(self.roots[2 * k]);
                    c = c.mul(self.roots[k]);
                    d = d.mul(self.roots[3 * k]);
                }
                let even = a.add(b);
                let odd = c.add(d);
                let v = c.sub(d);
                let rot = C {
                    a: v.b,
                    b: f32x4_neg(v.a),
                };
                block[j] = even.add(odd);
                block[j + Q] = a.sub(b).add(rot);
                block[j + 2 * Q] = even.sub(odd);
                block[j + 3 * Q] = a.sub(b).sub(rot);
            }
        }
    }
    pub fn fft(&self, x: &mut [C]) {
        assert_eq!(x.len(), self.n);
        self.radix4::<1>(x);
        self.radix4::<4>(x);
        self.radix4::<16>(x);
        if self.n >= 256 {
            self.radix4::<64>(x);
        }
        if self.n >= 1024 {
            self.radix4::<256>(x);
        }
        if self.n >= 4096 {
            self.radix4::<1024>(x);
        }
        if self.n >= 16384 {
            self.radix4::<4096>(x);
        }
        if self.n.ilog2() % 2 == 1 {
            let (l, r) = x.split_at_mut(self.n / 2);
            for (i, (u, v)) in l.iter_mut().zip(r).enumerate() {
                let b = (*v).mul(self.roots[i]);
                let a = *u;
                *v = a.sub(b);
                *u = a.add(b);
            }
        }
    }
}
