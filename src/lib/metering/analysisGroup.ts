import { Analyzer, type Readings } from './analyzer';
import type { Request } from './analyzer.worker';
import { defaults } from './settings';

// Every selected file has independent filters and history. Process one
// clock interval as a unit so a slow FFT cannot leave a stale overlay
// alongside a newer reading. A single worker serves the whole group.
export class AnalysisGroup {
  private analyzers = new Map<string, Analyzer>();

  constructor(private settings = defaults) {}

  analyze({ samples, rate, enabled, settings, resets, end, comparison }: Request): Readings {
    if (settings) this.settings = settings;
    const run = (id: string, planes: Float32Array[], rate: number, last: boolean) => {
      let analyzer = this.analyzers.get(id);
      if (!planes.length) {
        this.analyzers.delete(id);
        return null;
      }
      if (analyzer?.rate !== rate) {
        analyzer = new Analyzer(rate, this.settings);
        this.analyzers.set(id, analyzer);
      }
      analyzer.configure(settings, resets);
      return analyzer.process(planes, enabled, last);
    };
    const primary = run(comparison?.primary.label ?? '', samples, rate, end);
    if (!comparison) return primary;
    const layers = [{ ...comparison.primary, reading: primary }];
    for (const ref of comparison.references) {
      layers.push({ label: ref.label, color: ref.color, reading: run(ref.label, ref.samples, ref.rate, ref.ended || end) });
    }
    // Keep reading positions and drawing order fixed while auditioning A/B.
    layers.sort((a, b) => a.label.length - b.label.length || (a.label < b.label ? -1 : 1));
    return { ...primary, comparison: layers };
  }
}
