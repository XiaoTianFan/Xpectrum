//! Stereo-linked phase-gradient time stretching. The host advances two
//! clocks and supplies four overlapping windows per call. A stereo pair
//! shares a complex FFT. All channels share one unit rotation per bin.
//! See docs/WHOLE-TRACK.md for the phase estimator and its limitations.
#[cfg(not(target_feature = "simd128"))]
#[allow(dead_code)]
mod lanes;
#[cfg(not(target_feature = "simd128"))]
use lanes as ops;
use ops::*;
#[cfg(target_feature = "simd128")]
use std::arch::wasm32 as ops;
#[cfg(not(target_feature = "simd128"))]
fn f32x4_sqrt(x: v128) -> v128 {
    x.map(f32::sqrt)
}
use std::cell::RefCell;
mod fourier;
mod periodic;
#[cfg(target_feature = "simd128")]
mod rhythm;
use fourier::*;
#[derive(Clone, Copy, Default)]
struct Z {
    a: f32,
    b: f32,
}
impl Z {
    fn power(self) -> f32 {
        self.a * self.a + self.b * self.b
    }
    fn scale(self, x: f32) -> Z {
        Z {
            a: self.a * x,
            b: self.b * x,
        }
    }
    fn mul(self, x: Z) -> Z {
        Z {
            a: self.a * x.a - self.b * x.b,
            b: self.a * x.b + self.b * x.a,
        }
    }
    fn conj(self) -> Z {
        Z {
            a: self.a,
            b: -self.b,
        }
    }
    fn add(self, x: Z) -> Z {
        Z {
            a: self.a + x.a,
            b: self.b + x.b,
        }
    }
    fn unit(self) -> Z {
        let z = self.power();
        if z > 1e-30 {
            self.scale(1. / z.sqrt())
        } else {
            Z { a: 1., b: 0. }
        }
    }
}
#[inline(always)]
fn get(z: C, j: usize) -> Z {
    Z {
        a: lanes(z.a)[j],
        b: lanes(z.b)[j],
    }
}
type F = v128;
use ops::{
    f32x4_add as add, f32x4_div as div, f32x4_mul as mul, f32x4_splat as splat, f32x4_sub as sub,
};
fn before(x: F, old: f32) -> F {
    f32x4(
        old,
        f32x4_extract_lane::<0>(x),
        f32x4_extract_lane::<1>(x),
        f32x4_extract_lane::<2>(x),
    )
}
fn f(v: [f32; 4]) -> F {
    f32x4(v[0], v[1], v[2], v[3])
}
impl C {
    fn prev(self, old: Z) -> C {
        C {
            a: before(self.a, old.a),
            b: before(self.b, old.b),
        }
    }
    fn conj(self) -> C {
        C {
            a: self.a,
            b: f32x4_neg(self.b),
        }
    }
    fn power(self) -> F {
        power(self.a, self.b)
    }
    fn product(self, z: C) -> C {
        C {
            a: sub(mul(self.a, z.a), mul(self.b, z.b)),
            b: add(mul(self.a, z.b), mul(self.b, z.a)),
        }
    }
    fn plus(self, z: C) -> C {
        C {
            a: add(self.a, z.a),
            b: add(self.b, z.b),
        }
    }
    fn scale(self, v: F) -> C {
        C {
            a: mul(self.a, v),
            b: mul(self.b, v),
        }
    }
    fn norm(self) -> C {
        self.scale(div(splat(1.), f32x4_sqrt(add(self.power(), splat(1e-30)))))
    }
}
// A group delay of tau in the input should become D*tau in the
// output. Each vertical phase difference therefore needs an additional
// (D-1) times its angle. Use a per-frame local derivative.
struct Rotate {
    d: F,
    d2: F,
    a: F,
    b: F,
    c: F,
    e: F,
}
impl Rotate {
    fn new(p: [usize; 4], hop: usize) -> Self {
        let d = f(std::array::from_fn(|k| {
            let j = k.saturating_sub(1);
            let l = (k + 1).min(3);
            2. * ((((l - j) * hop) as f32 / (p[l] - p[j]) as f32) - 1.).clamp(-1., 1.)
        }));
        let d2 = mul(d, d);
        let a = mul(sub(splat(1.), d2), splat(1. / 3.));
        let b = mul(a, mul(sub(splat(4.), d2), splat(1. / 10.)));
        let c = mul(b, mul(sub(splat(9.), d2), splat(1. / 21.)));
        let e = mul(c, mul(sub(splat(16.), d2), splat(1. / 36.)));
        Self { d, d2, a, b, c, e }
    }
    fn apply(&self, z: C) -> C {
        // The window center accounts for half a turn between bins. Take
        // the half angle of -z so x = 1 - cos(angle/2) stays in [0,1].
        // Evaluate T_d(1-x) = cos(d acos(1-x)) and its derivative / d
        // for the sine component. No per-bin atan2, trigonometry or unwrap.
        let g = z.norm();
        let h = C {
            a: sub(splat(1.), g.a),
            b: f32x4_neg(g.b),
        }
        .norm();
        let x = sub(splat(1.), h.a);
        let p = |a: F, b: F, c: F, e: F| {
            add(
                splat(1.),
                mul(x, add(a, mul(x, add(b, mul(x, add(c, mul(x, e))))))),
            )
        };
        let w = mul(self.d, mul(h.b, p(self.a, self.b, self.c, self.e)));
        let v = sub(
            splat(1.),
            mul(
                x,
                mul(
                    self.d2,
                    p(
                        mul(self.a, splat(0.5)),
                        mul(self.b, splat(1. / 3.)),
                        mul(self.c, splat(0.25)),
                        mul(self.e, splat(0.2)),
                    ),
                ),
            ),
        );
        C { a: v, b: w }
    }
}
#[derive(Clone, Copy, Default)]
struct Link {
    twist: Z,
    across: Z,
    energy: f32,
}

struct State {
    info: Vec<Link>,
    rot: Vec<C>,
    temp: Vec<(C, C, F)>,
    active: Vec<bool>,
    plan: Plan,
    channels: usize,
    hop: usize,
    synth: Vec<f32>,
    read: Vec<f32>,
    overlap: Vec<f32>,
    weight: Vec<f32>,
    weight_end: usize,
    out: Vec<f32>,
    last: Vec<Z>,
    freq: Vec<C>,
    delayed: Vec<C>,
    bins: Vec<Z>,
    gain: Vec<Z>,
    fft: Vec<C>,
    times: [usize; 4],
}
thread_local! {static STATE:RefCell<Option<State>>=const{RefCell::new(None)};}
#[no_mangle]
pub fn init(n: usize, hop: usize, channels: usize) -> *mut f32 {
    assert!((1..=64).contains(&channels) && hop > 0 && hop <= n / 4);
    let mut plan = Plan::new(n);
    let window = &mut plan.window;
    let mut synth = vec![0.; n];
    // Continuous first-derivative Nuttall, with the exact dual for
    // arbitrary hop sizes. Squared window sums are periodic in the hop.
    let mut weights = vec![0.; hop];
    for (i, w) in window.iter_mut().enumerate() {
        // Expand the four cosines in powers of sin²(pi i / n),
        // already available in the shared FFT plan.
        let x = (*w as f64) * (*w as f64);
        *w = (x * (0.047808 + x * (0.548864 + x * 0.403328))) as f32;
        weights[i % hop] += (*w) * (*w);
    }
    for i in 0..n {
        synth[i] = window[i] / (weights[i % hop] * n as f32);
    }
    let l = n * channels.div_ceil(2);
    let mut s = State {
        active: vec![false; channels],
        info: vec![Link::default(); (n / 2 + 1) * 4],
        rot: vec![zero(); n / 2 + 1],
        temp: vec![(zero(), zero(), splat(0.)); n / 2 + 1],
        plan,
        channels,
        hop,
        synth,
        read: vec![0.; (n + 8 * hop) * channels],
        weight_end: 0,
        weight: vec![1.; n + 4 * hop],
        overlap: vec![0.; (n + 4 * hop) * channels],
        out: vec![0.; 4 * hop * channels + 4],
        last: vec![Z::default(); l],
        freq: vec![zero(); l],
        delayed: vec![zero(); l],
        bins: vec![Z::default(); 4 * (n / 2 + 1)],
        gain: vec![Z::default(); n / 2 + 1],
        fft: vec![zero(); n],
        times: [0; 4],
    };
    let ptr = s.read.as_mut_ptr();
    STATE.with_borrow_mut(|v| *v = Some(s));
    ptr
}
#[inline(always)]
fn read(x: &[f32], j: usize, t: [usize; 4]) -> v128 {
    f32x4(x[t[0] + j], x[t[1] + j], x[t[2] + j], x[t[3] + j])
}
impl State {
    fn reset_phase(&mut self) {
        self.last.fill(Z::default());
        self.gain.fill(Z::default());
        self.info.fill(Link::default());
    }
    fn analyze(&mut self) {
        let n = self.plan.n;
        let hop = self.hop;
        let pairs = self.channels.div_ceil(2);
        let step = n + 8 * hop;
        let used = self.times[3] + n + hop;
        for (c, channel) in self.read.chunks_exact(step).enumerate() {
            self.active[c] = channel[..used].iter().any(|&v| v != 0.);
        }
        for pair in 0..pairs {
            let src = &self.read[2 * pair * step..];
            let right = 2 * pair + 1 < self.channels && self.active[2 * pair + 1];
            if !self.active[2 * pair] && !right {
                self.freq[pair * n..(pair + 1) * n].fill(zero());
                self.delayed[pair * n..(pair + 1) * n].fill(zero());
                continue;
            }
            for prev in 0..2 {
                let t = self.times.map(|j| j + if prev == 0 { hop } else { 0 });
                for j in 0..n {
                    let w = f32x4_splat(self.plan.window[j]);
                    let a = f32x4_mul(read(src, j, t), w);
                    let b = if right {
                        f32x4_mul(read(&src[step..], j, t), w)
                    } else {
                        f32x4_splat(0.)
                    };
                    self.fft[self.plan.reverse[j]] = C { a, b };
                }
                self.plan.fft(&mut self.fft);
                let target = if prev == 0 {
                    &mut self.freq
                } else {
                    &mut self.delayed
                };
                target[pair * n..(pair + 1) * n].copy_from_slice(&self.fft);
            }
        }
    }
    // The cross spectrum with a second window exactly one synthesis
    // hop earlier estimates temporal phase advance without wrapping a
    // frequency difference. Accumulate both signs of each FFT bin to
    // sum L and R cross powers without downmix cancellation.
    fn links(&mut self) {
        let n = self.plan.n;
        let hop = self.hop;
        let pairs = self.channels.div_ceil(2);
        let m = n / 2;
        let r = Rotate::new(self.times, hop);

        for p in 0..pairs {
            let mut up = zero();
            let mut down = zero();
            for k in 0..=m {
                let a = p * n + k;
                let b = p * n + if k == 0 { 0 } else { n - k };
                let u = self.freq[a];
                let d = self.freq[b];
                let pu = u.prev(self.last[a]);
                let pd = d.prev(self.last[b]);
                self.last[a] = get(u, 3);
                self.last[b] = get(d, 3);
                let ac = pu
                    .product(self.delayed[a].conj())
                    .plus(pd.conj().product(self.delayed[b]));
                let grad = u.product(up.conj()).plus(d.conj().product(down));
                let energy = add(u.power(), d.power());
                up = u;
                down = d;
                if pairs > 1 {
                    if p == 0 {
                        self.temp[k] = (ac, grad, energy);
                    } else {
                        let old = self.temp[k];
                        self.temp[k] = (ac.plus(old.0), grad.plus(old.1), add(energy, old.2));
                    }
                    if p + 1 < pairs {
                        continue;
                    }
                }
                let (ac, grad, total) = if pairs > 1 {
                    self.temp[k]
                } else {
                    (ac, grad, energy)
                };
                let prev = before(total, self.info[3 * (m + 1) + k].energy);
                let cross = ac.scale(div(total, add(splat(1e-20), f32x4_pmax(total, prev))));
                let twist = r.apply(grad);
                for t in 0..4 {
                    self.info[t * (m + 1) + k] = Link {
                        twist: get(twist, t),
                        across: get(cross, t),
                        energy: lanes(total)[t],
                    };
                }
            }
        }
    }
    // Integrate a phase correction across time and frequency. Weight
    // adjacent bins by support. Favor the already integrated neighbor
    // slightly over the next bin's still provisional prediction.
    fn rotations(&mut self, first: usize) -> F {
        let m = self.plan.n / 2;
        let mut correction = [0.; 4];
        for t in 0..4 {
            let row = &self.info[t * (m + 1)..(t + 1) * (m + 1)];
            // Positive and negative frequency lobes overlap close to DC.
            // Keep them out of the recurrence on bass-dominated frames.
            // Retain the broadband path on attacks with little tonal support.
            let low = row[0].energy + row[1].energy + row[2].energy + row[3].energy;
            let high = row[5].energy + row[6].energy + row[7].energy + row[8].energy;
            correction[t] = (1.35 - 2. * high / (low + 1e-25)).clamp(0., 1.);
            let harmonic = self.harmonic(t, row);
            let mut pred = row[0].across.mul(self.gain[0]);
            let mut previous = Z::default();
            for k in 0..=m {
                let g = &row[k];
                let ahead = if k < m {
                    row[k + 1].across.mul(self.gain[k + 1])
                } else {
                    Z::default()
                };
                let mut z = pred.scale(0.4).add(g.twist.mul(previous));
                if k < m {
                    z = z.add(row[k + 1].twist.conj().mul(ahead));
                }
                let mut w = z.unit();
                if k == 0 || k == m {
                    w.b = 0.;
                }
                previous = w.scale(if k < 2 {
                    1.2 * g.energy * (1. - correction[t])
                } else {
                    1.2 * g.energy
                });
                self.gain[k] = w;
                self.bins[k * 4 + t] = w;
                pred = ahead;
            }
            if let Some(note) = harmonic {
                self.lock(t, note, first);
                correction[t] = 0.;
            }
        }
        for k in 0..=m {
            let z = &self.bins[k * 4..];
            self.rot[k] = C {
                a: f32x4(z[0].a, z[1].a, z[2].a, z[3].a),
                b: f32x4(z[0].b, z[1].b, z[2].b, z[3].b),
            };
        }
        f(correction)
    }
    fn synthesize(&mut self, correction: F) {
        let n = self.plan.n;
        let m = n / 2;
        let hop = self.hop;
        let pairs = self.channels.div_ceil(2);
        let span = n + 4 * hop;
        for p in 0..pairs {
            let stop = self.channels.min(2 * p + 2);
            if self.active[2 * p..stop].iter().any(|&v| v) {
                for k in 0..n {
                    let w = if k <= m {
                        self.rot[k]
                    } else {
                        self.rot[n - k].conj()
                    };
                    self.fft[self.plan.reverse[k]] = self.freq[p * n + k].product(w).conj();
                }
                // In the two bins closest to DC, rotate the analytic and mirror
                // components in opposite directions. The imaginary quadrature is
                // estimated from +/-9 neighbors (see dsp/vocoder_window.py).
                if lanes(correction).iter().any(|x| *x > 0.) {
                    let weight = correction;
                    let dry = sub(splat(1.), weight);
                    let a = p * n;
                    const COEFF: [[f32; 19]; 2] = [
                        [
                            0.019485188,
                            0.082245826,
                            0.205223144,
                            0.394490702,
                            0.64427879,
                            0.935701132,
                            1.233047571,
                            1.476874199,
                            1.530307605,
                            -0.0,
                            -1.530307605,
                            -1.4768742,
                            -1.233047571,
                            -0.935701132,
                            -0.64427879,
                            -0.394490702,
                            -0.205223144,
                            -0.082245826,
                            -0.019485188,
                        ],
                        [
                            -0.006344149,
                            -0.025956515,
                            -0.062134383,
                            -0.112781758,
                            -0.169401551,
                            -0.21534976,
                            -0.221993421,
                            -0.140775361,
                            0.133269079,
                            0.872278462,
                            1.92111327,
                            0.795640985,
                            0.627654058,
                            0.459558051,
                            0.308712048,
                            0.185624778,
                            0.095229452,
                            0.037745277,
                            0.008862934,
                        ],
                    ];
                    let g = self.rot[2];
                    for k in 0..=1 {
                        let mut z = zero();
                        let mut zn = zero();
                        for j in 0..19 {
                            let q = self.freq[a + (n + j - 9) % n];
                            z = z.plus(q.scale(splat(COEFF[k][j])));
                            zn = zn.plus(q.scale(splat(COEFF[k][18 - j])));
                        }
                        let y = self.freq[a + k].scale(g.a).plus(
                            C {
                                a: f32x4_neg(z.b),
                                b: z.a,
                            }
                            .scale(g.b),
                        );
                        self.fft[self.plan.reverse[k]] = y
                            .conj()
                            .scale(weight)
                            .plus(self.fft[self.plan.reverse[k]].scale(dry));
                        if k == 1 {
                            let yn = self.freq[a + n - k].scale(g.a).plus(
                                C {
                                    a: zn.b,
                                    b: f32x4_neg(zn.a),
                                }
                                .scale(g.b),
                            );
                            self.fft[self.plan.reverse[n - k]] = yn
                                .conj()
                                .scale(weight)
                                .plus(self.fft[self.plan.reverse[n - k]].scale(dry));
                        }
                    }
                }
                self.plan.fft(&mut self.fft);
            }
            for c in 2 * p..stop {
                let out = &mut self.overlap[c * span..(c + 1) * span];
                if self.active[c] {
                    for j in 0..n {
                        let freq = self.fft[j];
                        let z = if c % 2 == 0 {
                            freq.a
                        } else {
                            f32x4_neg(freq.b)
                        };
                        let v = lanes(f32x4_mul(z, f32x4_splat(self.synth[j])));
                        for t in 0..4 {
                            out[j + hop * t] += v[t];
                        }
                    }
                }
                self.out[c * hop * 4..(c + 1) * hop * 4].copy_from_slice(&out[..4 * hop]);
                out.copy_within(4 * hop.., 0);
                out[n..].fill(0.);
            }
        }
        if self.weight_end > 0 {
            // Only frames with a displaced analysis window need a
            // correction to the ordinary dual-window overlap sum.
            let count = 4 * hop;
            for chunk in self.out[..count * self.channels].chunks_exact_mut(count) {
                for (v, w) in chunk.iter_mut().zip(&self.weight[..self.weight_end]) {
                    *v /= w.max(0.07);
                }
            }
            let next = self.weight_end.saturating_sub(count);
            self.weight.copy_within(count..count + next, 0);
            self.weight[next..self.weight_end].fill(1.);
            self.weight_end = next;
        }
    }
}
#[no_mangle]
pub fn run(t1: usize, t2: usize, t3: usize, reset: bool, first: usize) -> *mut f32 {
    STATE.with_borrow_mut(|v| {
        let s = v.as_mut().unwrap();
        assert!(0 < t1 && t1 < t2 && t2 < t3 && t3 <= 7 * s.hop);
        if reset {
            s.reset_phase();
            s.overlap.fill(0.);
            s.weight.fill(1.);
            s.weight_end = 0;
        }
        s.out[s.channels * s.hop * 4..].fill(0.);
        s.times = [0, t1, t2, t3];
        s.analyze();
        if s.active.iter().any(|&v| v) {
            s.links();
            let correction = s.rotations(first);
            s.synthesize(correction);
        } else {
            // Let overlaps ring out once, then skip silent transforms.
            s.reset_phase();
            s.synthesize(splat(0.));
        }
        s.out.as_mut_ptr()
    })
}
