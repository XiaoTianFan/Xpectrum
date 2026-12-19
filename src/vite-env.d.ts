/// <reference types="vite/client" />

declare module 'virtual:stem-assets' {
  export const simd: boolean;
  const models: Record<import('./lib/stems/mix').StemModel, import('./lib/stems/download').Asset[]>;
  export default models;
}
