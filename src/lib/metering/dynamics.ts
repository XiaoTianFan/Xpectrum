// Short-term loudness distribution per EBU Tech 3342. Accumulate a new
// 3-second reading once per second. Fixed 0.1 LU bins bound live-session RAM.
export class Dynamics {
  private counts = new Uint32Array(1001);
  private count = 0;
  private energy = 0;
  private powers = new Float64Array(30);
  private peaks = new Float64Array(30);
  private power = 0;
  private peak = 0;
  private blocks = 0;
  crest?: number;
  range?: number;

  sample(l: number, r: number) {
    this.peak = Math.max(this.peak, Math.abs(l), Math.abs(r));
    this.power += (l * l + r * r) / 2;
  }

  // Retain the last 3 seconds so a new crest window need not restart LRA.
  tick(hop: number, shortTerm: number, crestMs: number) {
    this.powers[this.blocks % 30] = this.power / hop;
    this.peaks[this.blocks++ % 30] = this.peak;
    this.peak = this.power = 0;
    const count = crestMs / 100;
    if (this.blocks >= count) {
      let max = 0, energy = 0;
      for (let j = 1; j <= count; j++) {
        const i = (this.blocks - j) % 30;
        max = Math.max(max, this.peaks[i]);
        energy += this.powers[i];
      }
      this.crest = max > 0 ? 10 * Math.log10(count * max * max / energy) : undefined;
    } else this.crest = undefined;

    if (this.blocks < 30 || this.blocks % 10 || shortTerm <= -70) return;
    this.counts[Math.min(this.counts.length - 1, Math.round((shortTerm + 70) * 10))]++;
    this.count++;
    this.energy += 10 ** (shortTerm / 10);
    const gate = 10 * Math.log10(this.energy / this.count) - 20;
    const floor = Math.min(this.counts.length - 1, Math.max(0, Math.ceil((gate + 70) * 10)));
    let n = 0;
    for (let i = floor; i < this.counts.length; i++) n += this.counts[i];
    if (n < 2) {
      this.range = undefined;
      return;
    }
    const percentile = (fraction: number) => {
      let k = Math.round(fraction * (n - 1));
      for (let i = floor; i < this.counts.length; i++) {
        k -= this.counts[i];
        if (k < 0) return i;
      }
      return this.counts.length - 1;
    };
    this.range = (percentile(0.95) - percentile(0.1)) / 10;
  }
}
