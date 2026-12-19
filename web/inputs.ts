import {
  audioFile,
  microphone,
  type WebAudioInput,
} from '@soundor/web-runtime/input';

// The dry guitar the README plays, so the amp has something to answer the
// moment a visitor presses Play. Vite bundles it with the site.
const dryDi = new URL('../docs/audio/dry-di.wav', import.meta.url);

const decoded = new WeakMap<BaseAudioContext, Promise<AudioBuffer>>();

function load(context: BaseAudioContext, signal: AbortSignal) {
  let buffer = decoded.get(context);
  if (!buffer) {
    buffer = fetch(dryDi, { signal })
      .then((response) => {
        if (!response.ok) throw new Error(`The demo DI answered ${response.status}.`);
        return response.arrayBuffer();
      })
      .then((bytes) => context.decodeAudioData(bytes));
    // A failed or cancelled load must not be remembered.
    buffer.catch(() => decoded.delete(context));
    decoded.set(context, buffer);
  }
  return buffer;
}

/** The README's dry DI, looped. Leave Input at 0 dB; it peaks near −2 dBFS. */
export const demoInput: WebAudioInput = {
  id: 'centish-dry-di',
  label: 'Dry guitar DI · loop',
  async start({ context, destination, timeInSeconds, signal }) {
    const buffer = await load(context, signal);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(destination);
    source.start(0, timeInSeconds % buffer.duration);
    return () => {
      source.stop();
      source.disconnect();
    };
  },
};

// The microphone is how a guitar interface reaches the page: the browser
// lists it as an input device. The host asks for it without echo
// cancellation, noise suppression or automatic gain control.
export default [demoInput, microphone(), audioFile()];
