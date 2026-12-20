import {
  audioFile,
  microphone,
  type WebAudioInput,
} from '@soundor/web-runtime/input';
import { allChannels, createChannelGraph } from './channels';
import { applyOutput, channelChanged, findSaved, listDevices, savedChannel, savedDevice } from './devices';
import { installPanel } from './panel';

const icon = document.createElement('link');
icon.rel = 'icon';
icon.type = 'image/svg+xml';
icon.href = new URL('../assets/centish.svg', import.meta.url).href;
document.head.append(icon);
installPanel();

// The dry guitar the README plays, so the amp has something to answer the
// moment a visitor presses Play. Vite bundles it with the site.
const dryDi = new URL('../docs/audio/dry-di.wav', import.meta.url);

// Media Capture's `latency`, which the browser's DOM types do not list yet.
type CaptureConstraints = MediaTrackConstraints & { latency?: ConstrainDouble };
type CaptureSettings = MediaTrackSettings & { latency?: number };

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
    await applyOutput(context);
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

/**
 * A guitar interface as the browser's input device, asked for the lowest
 * latency the browser will give. The host's own Microphone input differs only
 * in what it asks for: this one adds a latency hint and the context's sample
 * rate, so the browser has no reason to buffer or resample the capture. It
 * also follows the devices chosen in the Devices panel. The rest of the round trip is the operating system's: see the README.
 */
export const liveInput: WebAudioInput = {
  id: 'centish-live',
  label: 'Guitar · low latency',
  async start({ context, destination, signal }) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone input needs HTTPS or localhost and a browser with microphone support');
    }
    const audio: CaptureConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      latency: { ideal: 0 },
      sampleRate: { ideal: context.sampleRate },
      // Every channel of the interface, so the player can choose the one with the guitar.
      channelCount: allChannels,
    };
    const chosen = savedDevice('input') && findSaved('input', (await listDevices()).inputs)?.deviceId;
    if (chosen) audio.deviceId = { exact: chosen };
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
    } catch (error) {
      // The chosen device is unplugged: fall back to the browser's default.
      if (!chosen || !(error instanceof DOMException) || error.name !== 'OverconstrainedError') throw error;
      console.warn('Centish could not find the chosen input, using the default');
      delete audio.deviceId;
      stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
    }
    await applyOutput(context);
    const stop = () => stream.getTracks().forEach((track) => track.stop());
    // Moved to another input while the permission prompt was open.
    if (signal.aborted) {
      stop();
      return () => {};
    }
    const source = context.createMediaStreamSource(stream);
    const capture: CaptureSettings | undefined = stream.getAudioTracks()[0]?.getSettings();
    const channels = createChannelGraph(context, source, capture?.channelCount ?? source.channelCount);
    const follow = () => channels.select(savedChannel());
    follow();
    window.addEventListener(channelChanged, follow);
    channels.output.connect(destination);
    if (context instanceof AudioContext) {
      const ms = (seconds: number | undefined) => (seconds === undefined ? undefined : Math.round(seconds * 1000 * 10) / 10);
      console.info('Centish live input, latency in ms as the browser reports it', {
        capture: ms(capture?.latency),
        contextBuffer: ms(context.baseLatency),
        output: ms(context.outputLatency),
        sampleRate: { context: context.sampleRate, capture: capture?.sampleRate },
        channels: channels.channels,
      });
    }
    return () => {
      window.removeEventListener(channelChanged, follow);
      channels.output.disconnect();
      channels.dispose();
      stop();
    };
  },
};

// The microphone is how a guitar interface reaches the page: the browser
// lists it as an input device. The host asks for it without echo
// cancellation, noise suppression or automatic gain control.
export default [demoInput, liveInput, microphone(), audioFile()];
