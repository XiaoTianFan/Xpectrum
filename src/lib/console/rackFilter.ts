import type { BandKey, ResolvedInsert } from './rack';
import { bandKeys } from './rack';
import type { Strip } from './model';

// An automated EQ retains two trapezoidal integrator states per channel
// instead of restarting a biquad at every knot. g prewarps the cutoff.
// The low, band and high outputs mix to the same six transfer functions
// as the Editor's Audio EQ Cookbook coefficients. No worklet allocation.
// Resolve property names once per module. Building them in settings()
// allocates strings at automation rate in every armed channel.
function properties(key: BandKey) {
  const q = `${key}Q` as const;
  if (key === 'highpass' || key === 'lowpass') return { key, cut: key, shape: undefined, on: undefined, hz: key, q };
  return { key, cut: undefined, shape: `${key}Shape` as const, on: `${key}On` as const, hz: `${key}Hz` as const, q };
}
const bands = bandKeys.map(properties);
function settings(out: Float64Array, f: ResolvedInsert, props: ReturnType<typeof properties>, rate: number) {
  const { key, cut } = props;
  const type = cut ?? f[props.shape];
  const active = f.enabled && f.eqOn && (cut ? !!f[key] : f[props.on]);
  const amount = active ? f.eqAmount * 0.01 : 0;
  const hz = f[props.hz];
  let g = Math.tan((Math.PI * Math.min(Math.max(0.01, hz), Math.floor(rate * 0.49))) / rate);
  let k = 1 / f[props.q];
  let m0 = 1,
    m1 = 0,
    m2 = 0;
  if (amount) {
    const a = cut ? 1 : 10 ** ((f[key] * amount) / 40);
    switch (type) {
      case 'bell':
        k /= a;
        m1 = k * (a * a - 1);
        break;
      case 'lowShelf':
        g /= Math.sqrt(a);
        m1 = k * (a - 1);
        m2 = a * a - 1;
        break;
      case 'highShelf':
        g *= Math.sqrt(a);
        m0 = a * a;
        m1 = k * a * (1 - a);
        m2 = 1 - a * a;
        break;
      case 'notch':
        m1 = -k * amount;
        break;
      case 'highpass':
        m1 = -k * amount;
        m2 = -amount;
        break;
      case 'lowpass':
        m0 = 1 - amount;
        m2 = amount;
        break;
    }
  }
  const a1 = 1 / (1 + g * (g + k));
  out[0] = a1;
  out[1] = g * a1;
  out[2] = g * g * a1;
  out[3] = m0;
  out[4] = m1;
  out[5] = m2;
}

type FixedSection = { x: number; y: number; values: number[] };
// The worklet processes its strips serially. This space is only used
// when changing filter implementations, never kept by a band.
const fixedSettings = new Float64Array(6);

class MovingBand {
  private l1 = 0;
  private l2 = 0;
  private r1 = 0;
  private r2 = 0;
  private values = new Float64Array(6);
  private goal = new Float64Array(6);
  private delta = new Float64Array(6);
  private active = false;
  private changing = false;
  constructor(readonly props: ReturnType<typeof properties>) {}
  reset() {
    this.l1 = this.l2 = this.r1 = this.r2 = 0;
  }
  hold() {
    this.changing = false;
  }
  transfer(left: FixedSection, right: FixedSection, intoMoving: boolean) {
    const a = this.values;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - fixedSettings[i]) > 1e-12) return;
    // Match the first two zero-input output samples of each section.
    // For integrator state z, y[0] = C z and y[1] = C A z. In the
    // transposed direct form these are x and y - a1*x. This gives a
    // two-by-two transform between the states without replaying audio.
    const c = a[4] * a[0] + a[5] * a[1];
    const d = a[5] * (1 - a[2]) - a[4] * a[1];
    const a1 = left.values[3];
    const e = c * (2 * a[0] - 1 + a1) + d * 2 * a[1];
    const f = d * (1 - 2 * a[2] + a1) - c * 2 * a[1];
    if (intoMoving) {
      const det = c * f - d * e;
      if (Math.abs(det) < 1e-18) return; // Nearly unity. Keep the bank crossfade.
      this.l1 = (f * left.x - d * left.y) / det;
      this.l2 = (c * left.y - e * left.x) / det;
      this.r1 = (f * right.x - d * right.y) / det;
      this.r2 = (c * right.y - e * right.x) / det;
    } else {
      left.x = c * this.l1 + d * this.l2;
      left.y = e * this.l1 + f * this.l2;
      right.x = c * this.r1 + d * this.r2;
      right.y = e * this.r1 + f * this.r2;
    }
  }
  get ringing() {
    return this.active && !!(this.l1 || this.l2 || this.r1 || this.r2);
  }
  segment(
    from: ResolvedInsert,
    to: ResolvedInsert,
    rate: number,
    frames: number,
    crossfade: number,
    continuous = false,
  ) {
    const a = this.values,
      b = this.goal;
    if (crossfade > 0) frames = crossfade;
    else if (continuous) a.set(b);
    else settings(a, from, this.props, rate);
    if (!frames && !continuous) b.set(a);
    else settings(b, to, this.props, rate);
    this.active = !!(a[3] !== 1 || a[4] || a[5] || b[3] !== 1 || b[4] || b[5]);
    if (!this.active) {
      this.reset();
      return;
    }
    this.changing = false;
    for (let i = 0; i < a.length; i++) {
      this.delta[i] = frames ? (b[i] - a[i]) / frames : 0;
      if (this.delta[i]) this.changing = true;
    }
  }
  apply(l: Float64Array, r: Float64Array, start: number, end: number) {
    if (!this.active) return;
    const changing = this.changing;
    const a = this.values,
      d = this.delta;
    let x = this.l1,
      y = this.l2,
      u = this.r1,
      v = this.r2;
    let a1 = a[0],
      a2 = a[1],
      a3 = a[2],
      m0 = a[3],
      m1 = a[4],
      m2 = a[5];
    for (let i = start; i < end; i++) {
      const L = l[i],
        R = r[i],
        h = L - y,
        j = R - v;
      const p = a1 * x + a2 * h,
        q = a1 * u + a2 * j;
      const s = y + a2 * x + a3 * h,
        t = v + a2 * u + a3 * j;
      x = 2 * p - x;
      y = 2 * s - y;
      u = 2 * q - u;
      v = 2 * t - v;
      l[i] = m0 * L + m1 * p + m2 * s;
      r[i] = m0 * R + m1 * q + m2 * t;
      if (changing) {
        a1 += d[0];
        a2 += d[1];
        a3 += d[2];
        m0 += d[3];
        m1 += d[4];
        m2 += d[5];
      }
    }
    a[0] = a1;
    a[1] = a2;
    a[2] = a3;
    a[3] = m0;
    a[4] = m1;
    a[5] = m2;
    this.l1 = Math.abs(x) > 1e-30 ? x : 0;
    this.l2 = Math.abs(y) > 1e-30 ? y : 0;
    this.r1 = Math.abs(u) > 1e-30 ? u : 0;
    this.r2 = Math.abs(v) > 1e-30 ? v : 0;
  }
}
export class MovingEQ {
  private bands = bands.map((props) => new MovingBand(props));
  private modulated: MovingBand[] = [];
  configure(curves: Strip['curves']) {
    // A frequency sweep in one band should not evaluate seven filter
    // designs at every automation boundary. Static sections keep their
    // position in the chain and their integrators between blocks.
    const lanes = Object.keys(curves).filter((k) => curves[k]?.length);
    const all = lanes.some((k) => k === 'fx.enabled' || k === 'fx.eqOn' || k === 'fx.eqAmount');
    this.modulated = this.bands.filter((b) => all || lanes.some((k) => k.startsWith('fx.' + b.props.key)));
  }
  transfer(fixed: ResolvedInsert, rate: number, left: FixedSection[], right: FixedSection[], intoMoving: boolean) {
    let j = 0;
    for (let i = 0; i < this.bands.length && j < left.length; i++) {
      const band = this.bands[i];
      settings(fixedSettings, fixed, band.props, rate);
      // The direct form omits disabled and unity sections.
      if (fixedSettings[3] === 1 && !fixedSettings[4] && !fixedSettings[5]) continue;
      band.transfer(left[j], right[j], intoMoving);
      j++;
    }
  }
  // A prior bank can feed a short transition into the static chain.
  // Stop its coefficient deltas at the last rendered sample.
  hold() {
    for (const b of this.bands) b.hold();
  }
  private settling = false;
  reset() {
    this.settling = false;
    for (const b of this.bands) b.reset();
  }
  get ringing() {
    for (let i = 0; i < this.bands.length; i++) if (this.bands[i].ringing) return true;
    return false;
  }
  segment(
    from: ResolvedInsert,
    to: ResolvedInsert,
    rate: number,
    frames: number,
    crossfade: number,
    continuous: boolean,
  ) {
    // A revision can also remove a band lane. Let that section reach
    // its manual setting before omitting it from future control ticks.
    const sections = crossfade > 0 || this.settling || !continuous ? this.bands : this.modulated;
    this.settling = crossfade > 0;
    for (let i = 0; i < sections.length; i++) sections[i].segment(from, to, rate, frames, crossfade, continuous);
  }
  apply(l: Float64Array, r: Float64Array, start: number, end: number) {
    for (let i = 0; i < this.bands.length; i++) this.bands[i].apply(l, r, start, end);
  }
}
