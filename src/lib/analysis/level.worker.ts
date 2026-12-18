import { levelScan } from './trackLevel';

let scan: ReturnType<typeof levelScan>;
self.onmessage = ({ data }) => {
  if (data.rate) scan = levelScan(data.rate);
  scan.push(data.planes);
  self.postMessage(data.last ? scan.finish() : null);
};
