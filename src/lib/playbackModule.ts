// Ship the small, self-contained worklet with the application. Registration
// still belongs to each real output context, created in the user's gesture.
let source: Blob | undefined;

export function preparePlaybackModule(script: string) {
  source = new Blob([script], { type: 'text/javascript' });
}

export async function registerPlaybackModule(worklet: AudioWorklet) {
  if (source) {
    let url: string | undefined;
    try {
      url = URL.createObjectURL(source);
      await worklet.addModule(url);
      return;
    } catch {
      // A restrictive script policy can allow same-origin URLs but block blobs.
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  await worklet.addModule(`${import.meta.env.BASE_URL}xpectrum-audio-worklet.js?v=10`);
}
