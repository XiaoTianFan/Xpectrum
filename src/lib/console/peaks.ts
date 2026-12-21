// Peak pyramid for in-progress takes. Keep redraw cost proportional to the
// visible width even during long recordings. The first buckets cover one
// audio-thread clock report. Level k is the max of 2^k reports.
export class LivePeaks {
  private levels: number[][] = [[]];
  get length() {
    return this.levels[0].length;
  }
  add(value: number) {
    let level = 0;
    for (;;) {
      const bins = this.levels[level] ?? (this.levels[level] = []);
      const n = bins.push(value);
      if (n % 2) break;
      value = Math.max(bins[n - 2], value);
      level++;
    }
  }
  visible(pixelsPerPeak: number, start: number, width: number, draw: (x: number, size: number, peak: number) => void) {
    if (!this.length || pixelsPerPeak <= 0 || width <= 0) return;
    const depth = Math.min(this.levels.length - 1, Math.max(0, Math.floor(-Math.log2(pixelsPerPeak))));
    const stride = 2 ** depth;
    const bins = this.levels[depth];
    const size = stride * pixelsPerPeak;
    const first = Math.max(0, Math.floor(start / size));
    const last = Math.min(bins.length, Math.ceil((start + width) / size));
    for (let i = first; i < last; i++) draw(i * size - start, size, bins[i]);
    // The unfinished last bucket consists of at most one bin per level.
    if (last === bins.length && this.length % stride) {
      let peak = 0;
      for (let i = 0; i < depth; i++) {
        const finer = this.levels[i];
        if (finer.length % 2) peak = Math.max(peak, finer.at(-1));
      }
      draw(last * size - start, (this.length % stride) * pixelsPerPeak, peak);
    }
  }
}
