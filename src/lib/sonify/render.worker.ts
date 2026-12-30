import { render, type RenderCache } from './render';
import type { Request, Edit, Material } from './model';

let material: Material;
let edit: Edit;
const cache: RenderCache = {};
self.onmessage = ({ data }: MessageEvent<Partial<Request>>) => {
  try {
    if (data.material) cache.texture = undefined;
    material = data.material ?? material;
    edit = data.settings.output === 'track' ? undefined : (data.edit ?? edit);
    const result = render(
      { material, edit, settings: data.settings },
      (part) => self.postMessage({ part }),
      cache,
    );
    const transfer: Transferable[] = [result.chart.buffer, ...result.planes.map((x) => x.buffer)];
    if (result.image) transfer.push(result.image.pixels.buffer);
    if (result.originalChart) transfer.push(result.originalChart.buffer);
    self.postMessage({ result }, { transfer });
  } catch (error) {
    self.postMessage({ error: (error as Error).message });
  }
};
