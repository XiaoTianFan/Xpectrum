//! Keep a sustained note's partials in phase during time stretching.
//!
//! First screen in the spectrum, then verify the repeat in the waveform.
//! Only a whole-frame decision is safe here: locking to a bass note in a
//! mix could retune a quieter, unrelated source. Use the same confidence
//! and rotations for all channels, including opposite-polarity pairs.

use super::{Link, State, Z};
use std::f32::consts::{PI, TAU};

pub(super) struct Note {
    root: usize,
    frequency: f32, // in FFT bins
    strength: f32,
    previous: Z,
}

#[inline]
fn peak(row: &[Link], k: usize, floor: f32) -> bool {
    let p = row[k].energy;
    p > floor && p > row[k - 1].energy && p >= row[k + 1].energy
}

fn position(row: &[Link], k: usize) -> f32 {
    let p = row[k].energy;
    let l = (row[k - 1].energy / p).max(1e-6).ln();
    let r = (row[k + 1].energy / p).max(1e-6).ln();
    k as f32 + 0.5 * (l - r) / (l + r)
}

// Accumulate 1 - cosine similarity in short intervals. Weight by the
// product of the energies: a fade or tremolo can change the amplitude
// between periods, and single, unpaired attacks should give no support.
#[derive(Default)]
struct Residual {
    error: f32,
    power: f32,
}

impl Residual {
    #[inline]
    fn measure(&mut self, count: usize, groups: usize, mut pair: impl FnMut(usize) -> (f32, f32)) {
        let mut start = 0;
        for g in 1..=groups {
            let end = g * count / groups;
            let (mut aa, mut ab, mut bb) = (0., 0., 0.);
            for k in start..end {
                let (u, v) = pair(k);
                aa += u * u;
                ab += u * v;
                bb += v * v;
            }
            let w = (aa * bb).sqrt();
            self.error += (w - ab) * w;
            self.power += w * w;
            start = end;
        }
    }
}

// Only the lowest fundamentals need a lag search. Their window lobes
// overlap enough to bias the spectral maximum by a fraction of a bin.
fn bass_period(x: &[f32], f: f32) -> Option<f32> {
    let n = x.len();
    let step = n / 512;
    let lower = (n as f32 / (f + 0.6)) as usize;
    let upper = ((n as f32 / (f - 0.6)) as usize).min(n * 2 / 3);
    let count = n - upper;
    // Sample the strongest edge in addition to the jittered grid. The
    // only distinction between two lags may be one step of a pulse.
    let mut edge = 2 * step;
    let mut steep = 0.;
    for i in 2 * step..count - 2 * step {
        let slope = (x[i] - x[i - 1]).abs();
        if slope > steep {
            steep = slope;
            edge = i;
        }
    }
    let probe = |k: usize, len: usize| {
        if k < 96 {
            (k * 96 + (37 * k) % 96) * len / (96 * 96)
        } else {
            edge + (k - 96) * step - 2 * step
        }
    };
    let indices: [usize; 101] = std::array::from_fn(|k| probe(k, count));
    let sum: f32 = indices.iter().map(|&i| x[i].abs()).sum();
    let mut best = lower;
    let mut min = f32::INFINITY;
    for lag in (lower..=upper).step_by(step) {
        let mut error = 0.;
        for i in indices {
            error += (x[i] - x[i + lag]).abs();
            if error >= min {
                break;
            }
        }
        if error < min {
            best = lag;
            min = error;
        }
    }
    if min > 0.35 * sum || sum < 1e-14 {
        // A note can start in the middle of the window. Look for the
        // repeat on the full overlap, allowing for a moving envelope.
        min = f32::INFINITY;
        for lag in (lower..=upper).step_by(step) {
            let mut r = Residual::default();
            let mut add = |k: usize| {
                let j = probe(k, n - lag);
                (x[j], x[j + lag])
            };
            r.measure(96, 8, &mut add);
            r.measure(5, 1, |k| add(96 + k));
            if r.power > 1e-18 && r.error < min * r.power {
                best = lag;
                min = r.error / r.power;
            }
        }
        if min > 0.05 {
            return None;
        }
    }
    // Refine on every sample, with early rejection of poor lags.
    let mut result = best;
    min = f32::INFINITY;
    let span = n * 15 / 16 - best - 2 * step;
    for lag in best - 2 * step..=best + 2 * step {
        let mut e = 0.;
        for j in 0..span {
            let v = x[j] - x[j + lag];
            e += v * v;
            if e >= min {
                break;
            }
        }
        if e < min {
            result = lag;
            min = e;
        }
    }
    Some(result as f32)
}

// Jitter consecutive probes to avoid synchronous sampling of a tone.
#[inline]
fn sample(k: usize, span: usize) -> usize {
    (k * 256 + ((k * 93) % 256)) * span / (256 * 256)
}

// Linear interpolation understates the agreement of the top partials.
// Only recheck plausible matches with the windowed-sinc interpolator.
fn verify<'a>(signals: impl Iterator<Item = &'a [f32]>, period: f32) -> Residual {
    let a = period as usize;
    let u = period.fract();
    let mut taps = [0.; 16];
    let mut sum = 0.;
    for (j, w) in taps.iter_mut().enumerate() {
        let z = j as f32 - 7. - u;
        let t = z * z / 64.;
        let win = (1. - t) * (1. - t) * (1. - 0.48 * t);
        *w = win * (PI * z).sin() / (PI * z);
        sum += *w;
    }
    let mut r = Residual::default();
    for x in signals {
        let span = 15 * x.len() / 16 - a - 1;
        r.measure(256, 16, |k| {
            let i = sample(k, span);
            let mut y = 0.;
            for j in 0..16 {
                y += taps[j] * x[i + a - 7 + j];
            }
            (x[i], y / sum)
        });
    }
    r
}

// Refine a low fundamental by differentiating an interpolated local
// average. Smoothing suppresses the bias of a sharp, near-Nyquist edge
// towards integer lags. Use double precision for the accumulated slope.
fn refine<'a>(signals: impl Iterator<Item = &'a [f32]>, period: f32) -> f32 {
    let a = period as usize;
    let u = period.fract();
    let mut num = 0f64;
    let mut denom = 1e-23;
    for x in signals {
        let sum = |i: usize| {
            x[i - 3]
                + x[i + 3]
                + 6. * (x[i - 2] + x[i + 2])
                + 15. * (x[i - 1] + x[i + 1])
                + 20. * x[i]
        };
        for j in (8..x.len() - a - 9).step_by(2) {
            let y0 = sum(j + a);
            let y1 = sum(j + a + 1);
            let m0 = sum(j + a - 1);
            let p1 = sum(j + a + 2);
            let z = 0.5 * (y1 - m0);
            let diff = (m0 - 2. * y0 + y1) * 0.5;
            let jerk = (p1 - m0 - 3. * (y1 - y0)) / 6.;
            let v = sum(j) - y0 - u * (z + u * diff + (u * u - 1.) * jerk);
            let dx = z + 2. * u * diff + (3. * u * u - 1.) * jerk;
            num += v as f64 * dx as f64;
            denom += dx as f64 * dx as f64;
        }
    }
    period + (num / denom).clamp(-0.2, 0.2) as f32
}

// For well separated partials, use the slope of a fit through several
// peak locations instead of trusting the first peak at a note onset.
fn fit(row: &[Link], f: f32, center: f32) -> f32 {
    let mut sum = 0.;
    let mut norm = 0.;
    for k in 3..(row.len() - 2).min((32. * f) as usize + 1) {
        if !peak(row, k, center * 0.0003) {
            continue;
        }
        let v = position(row, k);
        let h = (v / f).round();
        if h < 1. || (v - h * f).abs() > 0.4 + h * 0.12 {
            continue;
        }
        let weight = row[k].energy.sqrt();
        sum += weight * h * v;
        norm += weight * h * h;
    }
    if norm > 1e-15 {
        sum / norm
    } else {
        f
    }
}

// Waveform correlation alone can miss an independent note tens of dB
// below a strong one. Use tighter tolerances for quiet, isolated peaks
// than for neighboring harmonics with overlapping window lobes.
fn confidence(row: &[Link], center: f32, f: f32, ratio: f32) -> Option<f32> {
    let mut strength = ((0.008 - ratio) / 0.006).clamp(0., 1.);
    for k in 6..row.len() - 6 {
        if !peak(row, k, center * 1e-8) {
            continue;
        }
        let p = row[k].energy;
        if row[k - 4].energy + row[k + 4].energy > p * 0.0008 {
            continue;
        }
        let v = position(row, k);
        let error = (v - f * (v / f).round()).abs();
        let local = |j: usize| {
            row.get(j)
                .is_some_and(|v| v.energy > p * 0.04 && v.energy < p * 25.)
        };
        let nearby = (1..=2).any(|h| {
            let offset = (h as f32 * f).round() as usize;
            offset >= 4 && (local(k + offset) || k >= offset && local(k - offset))
        });
        let tolerance = if p < center * 0.035 && !nearby {
            0.012
        } else {
            0.16
        };
        if error > tolerance {
            let evidence =
                ((error - tolerance) / tolerance).min(1.) * ((p / center * 1e8 - 1.) * 0.2).min(1.);
            strength = strength.min(1. - evidence);
            if strength <= 0. {
                return None;
            }
        }
    }
    Some(strength)
}

impl State {
    fn signals(&self, t: usize) -> impl Iterator<Item = &[f32]> + Clone {
        let n = self.plan.n;
        let start = self.hop + self.times[t];
        self.read
            .chunks_exact(n + 8 * self.hop)
            .zip(&self.active)
            .filter_map(move |(x, &active)| active.then_some(&x[start..start + n]))
    }

    pub(super) fn harmonic(&self, t: usize, row: &[Link]) -> Option<Note> {
        let n = self.plan.n;
        if n < 512 {
            return None;
        }
        let last = n / 10;
        let top = row[1..last].iter().fold(1e-16_f32, |m, z| m.max(z.energy));
        let root = (2..last).find(|&k| peak(row, k, top * 0.22))?;
        let center = row[root].energy;
        let f = position(row, root);
        // Reject a single tone even when its main lobe reaches the
        // bin of the second harmonic near DC.
        let h2 = (2. * f).round() as usize;
        let h3 = (3. * f).round() as usize;
        if row[h3].energy + row[h3 + 1].energy + row[h3 + 2].energy < center * 0.001
            && (row[h2].energy < center * 0.001 || row[h2].energy < row[h2 - 1].energy)
        {
            return None;
        }

        let signals = self.signals(t);
        let mut period = if root <= 4 {
            let mut best = None;
            let mut most = 0.;
            for x in signals.clone() {
                let energy = x.iter().step_by(n / 64).map(|v| v * v).sum::<f32>();
                if energy > most {
                    most = energy;
                    best = Some(x);
                }
            }
            bass_period(best?, f)?
        } else {
            n as f32 / f
        };

        // Joint least squares on the fractional lag. Low notes contain
        // few cycles, so verify them with the complete overlap.
        let mut r = Residual::default();
        let rounds = if root < 6 { 3 } else { 2 };
        for round in 0..rounds {
            r = Residual::default();
            let a = period as usize;
            let u = period.fract();
            let span = 15 * n / 16 - a - 1;
            let probes = if root < 6 { span } else { 256 };
            let mut slope = 0.;
            let mut cross = 0.;
            for x in signals.clone() {
                r.measure(probes, 12, |k| {
                    let i = if root < 6 { k } else { sample(k, span) };
                    let dx = x[i + a + 1] - x[i + a];
                    let y = x[i + a] + dx * u;
                    cross += dx * (x[i] - y);
                    slope += dx * dx;
                    (x[i], y)
                });
            }
            if r.error > r.power * 0.035 {
                return None;
            }
            let step = cross / (slope + 1e-17);
            if step.abs() < 0.002 || step.abs() > 2. || round == rounds - 1 {
                break;
            }
            period += step;
        }
        if root <= 5 && r.error < r.power * 0.01 {
            period = refine(signals, period);
        } else if root > 5
            && r.error > 0.00015 * r.power
            && period.fract() > 0.03
            && period.fract() < 0.97
        {
            r = verify(signals, period);
        }
        let ratio = r.error / (r.power + 1e-18);
        if !ratio.is_finite() || ratio > 0.008 || r.power < 1e-24 {
            return None;
        }
        let f = n as f32 / period;
        let frequency = if root > 5 { fit(row, f, center) } else { f };
        let strength = confidence(row, center, frequency, ratio)?;
        Some(Note {
            root,
            frequency,
            strength,
            previous: self.gain[root],
        })
    }

    // A shift of d samples multiplies the transform by exp(i k 2πd/n).
    // The analysis window moves too. Correct the overlap sum for its
    // fractional displacement, once per frame for all channels.
    fn shift_window(&mut self, t: usize, delay: f32, strength: f32) {
        let n = self.plan.n;
        let index = delay.floor() as isize;
        let fract = delay - index as f32;
        let window = &self.plan.window;
        for j in 0..n {
            let k = (j as isize + index) as usize & (n - 1);
            let raw = window[k] + (window[(k + 1) & (n - 1)] - window[k]) * fract;
            self.weight[t * self.hop + j] +=
                strength * (raw - window[j]) * (n as f32 * self.synth[j]);
        }
        self.weight_end = t * self.hop + n;
    }

    pub(super) fn lock(&mut self, t: usize, note: Note, first: usize) {
        let Note {
            root,
            frequency: f,
            strength,
            previous,
        } = note;
        let n = self.plan.n;
        let dt = if t == 0 {
            first
        } else {
            self.times[t] - self.times[t - 1]
        };
        let unit = if root > 5 {
            self.gain[root]
        } else if previous.power() < 0.1 {
            Z { a: 1., b: 0. }
        } else {
            let angle = TAU * (self.hop as f32 - dt as f32) * f / (n as f32);
            let (b, a) = angle.sin_cos();
            previous.mul(Z { a, b }).unit()
        };
        // The host uses this confidence to keep the transient envelope
        // correction from tracking individual cycles on sustained notes.
        self.out[self.channels * self.hop * 4 + t] = strength;
        let mut target = Z { a: 1., b: 0. };
        let mut limit = f * 0.5;
        let mut rotation = Z { a: 1., b: 0. };
        let mut inc = rotation;
        if root <= 6 {
            let angle = unit.b.atan2(unit.a) / f;
            self.shift_window(t, angle * n as f32 / TAU, strength);
            let (b, a) = angle.sin_cos();
            inc = Z { a, b };
        }
        for k in 0..self.gain.len() {
            // Harmonic h takes h times the correction of the fundamental.
            // Carry the resulting angle into the next phase integration.
            if k as f32 >= limit {
                target = target.mul(unit);
                limit += f;
            }
            let free = self.gain[k].scale(1. - strength);
            self.gain[k] = free.add(target.scale(strength)).unit();
            if root > 6 {
                if k != 0 && k != n / 2 {
                    self.bins[k * 4 + t] = self.gain[k];
                }
            } else {
                // Below seven bins, the harmonic lobes overlap. Shift
                // the whole window coherently instead of splitting them.
                if k == n / 2 {
                    rotation.b = 0.;
                }
                self.bins[k * 4 + t] = free.add(rotation.scale(strength));
                rotation = rotation.mul(inc);
                if k % 64 == 63 {
                    rotation = rotation.unit();
                }
            }
        }
    }
}
