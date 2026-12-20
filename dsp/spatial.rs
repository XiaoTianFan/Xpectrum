//! A confidence-weighted multichannel Wiener estimate. The mixture
//! (four planes) and magnitudes (four pairs) become three stereo complex
//! estimates in place, one small group of frequency bins at a time.
use super::STATE;

#[derive(Clone, Copy, Default)]
struct Mask {
    left: f64,
    right: f64,
    energy: f64,
}
#[derive(Clone, Copy, Default)]
struct Covariance {
    l: f64,
    r: f64,
    real: f64,
    imag: f64,
}
impl Covariance {
    fn add(&mut self, w: f64, c: Self) {
        self.l += w * c.l;
        self.r += w * c.r;
        self.real += w * c.real;
        self.imag += w * c.imag;
    }
    fn normalize(&mut self) {
        let scale = 2. / (self.l + self.r + 1e-30);
        self.l = self.l * scale + 0.001;
        self.r = self.r * scale + 0.001;
        self.real *= scale;
        self.imag *= scale;
    }
}
fn mixture(x: &[f32], n: usize, j: usize) -> [f64; 4] {
    std::array::from_fn(|i| x[(8 + i) * n + j] as f64)
}
fn bin(x: &mut [f32], n: usize, first: usize, masks: &mut [[Mask; 4]]) {
    let mut spatial = [Covariance::default(); 4];
    for (t, frame) in masks.iter_mut().enumerate() {
        let j = first + t;
        let m: [f64; 8] = std::array::from_fn(|i| x[i * n + j] as f64);
        let a = m[0] + m[2] + m[4] + m[6];
        let b = m[1] + m[3] + m[5] + m[7];
        let [lr, li, rr, ri] = mixture(x, n, j);
        for i in 0..4 {
            let u = m[i * 2];
            let v = m[i * 2 + 1];
            let other = if i == 2 { 1. } else { 0. };
            let ml = if a > 1e-20 { u / a } else { other };
            let mr = if b > 1e-20 { v / b } else { other };
            // Trust a source's direction most on frames where it dominates.
            // Use one confidence for the pair to preserve relative panning.
            let weight = (ml + mr) * (ml + mr);
            let l = ml * weight;
            let r = mr * weight;
            spatial[i].l += (lr * lr + li * li) * l * l;
            spatial[i].r += (rr * rr + ri * ri) * r * r;
            spatial[i].real += (lr * rr + li * ri) * l * r;
            spatial[i].imag += (li * rr - lr * ri) * l * r;
            let p = u * u + v * v;
            // A 1.5 power law softens the hard nulls of a squared mask.
            frame[i] = Mask {
                left: ml,
                right: mr,
                energy: (p * p.sqrt()).sqrt(),
            };
        }
    }
    for c in &mut spatial {
        c.normalize();
    }
    for (t, frame) in masks.iter().enumerate() {
        let j = first + t;
        let [lr, li, rr, ri] = mixture(x, n, j);
        let mut sum = Covariance::default();
        for i in 0..4 {
            sum.add(frame[i].energy, spatial[i]);
        }
        let Covariance { l, r, real, imag } = sum;
        let det = l * r - real * real - imag * imag;
        let singular = det <= (l + r) * (l + r) * 1e-12 + 1e-60;
        let inv = if singular { 0. } else { 1. / det };
        let ur = (r * lr - real * rr + imag * ri) * inv;
        let ui = (r * li - real * ri - imag * rr) * inv;
        let vr = (l * rr - real * lr - imag * li) * inv;
        let vi = (l * ri - real * li + imag * lr) * inv;
        // A stereo projection must not inject sound into a hard-panned
        // rest. Fade back to phase-preserving masks on one-sided input.
        let ll = lr * lr + li * li;
        let rr2 = rr * rr + ri * ri;
        let balance = (ll - rr2) / (ll + rr2 + 1e-30);
        let amount = if singular {
            0.
        } else {
            0.9 * (1. - balance.powi(4))
        };
        for (out, i) in [0, 1, 3].into_iter().enumerate() {
            let mask = frame[i];
            let Covariance {
                l: u,
                r: v,
                real: b,
                imag: d,
            } = spatial[i];
            let blend =
                |phase: f64, value: f64| (phase + amount * (mask.energy * value - phase)) as f32;
            let at = out * 4 * n + j;
            x[at] = blend(lr * mask.left, u * ur + b * vr - d * vi);
            x[at + n] = blend(li * mask.left, u * ui + b * vi + d * vr);
            x[at + 2 * n] = blend(rr * mask.right, v * vr + b * ur + d * ui);
            x[at + 3 * n] = blend(ri * mask.right, v * vi + b * ui - d * ur);
        }
    }
}
#[no_mangle]
pub fn refine(frames: usize) {
    STATE.with_borrow_mut(|s| {
        let n = s.input.len() / 12;
        assert_eq!(n % frames, 0);
        let mut masks = vec![[Mask::default(); 4]; frames];
        for first in (0..n).step_by(frames) {
            bin(&mut s.input, n, first, &mut masks);
        }
    });
}
