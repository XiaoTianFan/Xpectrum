//! Sample-rate conversion for round-trip listening. Use the exact rational
//! phase for ordinary rates, including 44.1 <-> 48 kHz. At unusual rates,
//! interpolate only the coefficients. The bank stays bounded as taps grow.
use std::{arch::wasm32::*, cell::RefCell, f64::consts::PI};

#[derive(Default)]
struct Filter {
    source: u32,
    target: u32,
    phases: usize,
    table: Vec<Vec<f64>>,
    radius: usize,
    width: f64,
}

fn gcd(a: u32, b: u32) -> u32 {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}

impl Filter {
    fn setup(&mut self, source: u32, target: u32) {
        if self.source == source && self.target == target {
            return;
        }
        self.source = source;
        self.target = target;
        self.width = (source as f64 / target as f64).max(1.);
        self.radius = (self.width * 96.).ceil() as usize;
        let n = (target / gcd(source, target)) as usize;
        self.phases = n.min((3072. / self.width).ceil() as usize);
        self.table = vec![vec![]; self.phases + 1];
    }

    fn ensure(&mut self, i: usize) {
        let row = &mut self.table[i];
        if !row.is_empty() {
            return;
        }
        let fc = 0.956 / self.width;
        let mut sum = 0.;
        for k in 0..2 * self.radius {
            let x = PI * (k as f64 - self.radius as f64 + 1. - i as f64 / self.phases as f64);
            let t = x / self.radius as f64;
            let w =
                0.35875 + 0.48829 * t.cos() + 0.14128 * (2. * t).cos() + 0.01168 * (3. * t).cos();
            let h = if x == 0. { fc } else { w * (fc * x).sin() / x };
            row.push(h);
            sum += h;
        }
        for h in row {
            *h /= sum;
        }
    }
}

fn fir<const BLEND: bool>(samples: &[f64], a: &[f64], b: &[f64], f: f64) -> f32 {
    let mut sum = [f64x2_splat(0.); 4];
    let mut i = 0;
    let len = samples.len();
    assert!(a.len() >= len && (!BLEND || b.len() >= len));
    // Keep four independent accumulators in registers. Reusing a
    // pre-expanded tile avoids converting each f32 input 192+ times.
    while i + 8 <= len {
        for j in 0..4 {
            let at = i + j * 2;
            // One 128-bit sample pair and two 64-bit coefficients lie
            // inside the checked slices, including at truncated edges.
            unsafe {
                let x = v128_load(samples.as_ptr().add(at).cast());
                let mut h = v128_load(a.as_ptr().add(at).cast());
                if BLEND {
                    let y = v128_load(b.as_ptr().add(at).cast());
                    h = f64x2_add(h, f64x2_mul(f64x2_sub(y, h), f64x2_splat(f)));
                }
                sum[j] = f64x2_add(sum[j], f64x2_mul(x, h));
            }
        }
        i += 8;
    }
    let v = f64x2_add(f64x2_add(sum[0], sum[1]), f64x2_add(sum[2], sum[3]));
    let mut y = f64x2_extract_lane::<0>(v) + f64x2_extract_lane::<1>(v);
    for k in i..len {
        let h = if BLEND {
            a[k] + (b[k] - a[k]) * f
        } else {
            a[k]
        };
        y += h * samples[k];
    }
    y as f32
}

#[derive(Default)]
struct State {
    bank: Filter,
    src: Vec<f32>,
    samples: Vec<f64>,
    out: Vec<f32>,
}
thread_local!(static STATE: RefCell<State> = Default::default());

#[no_mangle]
pub fn input(count: usize) -> *mut f32 {
    STATE.with_borrow_mut(|s| {
        s.src.resize(count, 0.);
        s.src.as_mut_ptr()
    })
}

#[no_mangle]
pub fn convert(
    source: u32,
    target: u32,
    channels: usize,
    from: u32,
    offset: u32,
    n: usize,
) -> *const f32 {
    STATE.with_borrow_mut(|s| {
        let bank = &mut s.bank;
        bank.setup(source, target);
        let len = s.src.len() / channels;
        s.out.resize(n * channels, 0.);
        s.samples.resize(s.src.len(), 0.);
        for (y, x) in s.samples.iter_mut().zip(&s.src) {
            *y = *x as f64;
        }
        for j in 0..n {
            let time = (offset as u64 + j as u64) * source as u64;
            let first = (time / target as u64) as i64 - from as i64 + 1 - bank.radius as i64;
            let pos = time % target as u64 * bank.phases as u64;
            let i = (pos / target as u64) as usize;
            let rem = (pos % target as u64) as u32;
            bank.ensure(i);
            if rem > 0 {
                bank.ensure(i + 1);
            }
            let begin = first.max(0) as usize;
            let skip = (-first).max(0) as usize;
            let count = (2 * bank.radius - skip).min(len - begin);
            let a = &bank.table[i][skip..];
            for c in 0..channels {
                let at = c * len + begin;
                let x = &s.samples[at..at + count];
                s.out[c * n + j] = if rem == 0 {
                    fir::<false>(x, a, &[], 0.)
                } else {
                    fir::<true>(x, a, &bank.table[i + 1][skip..], rem as f64 / target as f64)
                };
            }
        }
        s.out.as_ptr()
    })
}
