/**
 * An interface hands the browser every input as a channel of one stream. This
 * splits them, so the amp can listen to one (a guitar in Input 2) or to all of
 * them mixed, and so each channel can have a level meter.
 */

export interface ChannelGraph {
  channels: number;
  /** The node that carries the chosen channel, or all of them mixed, as mono. */
  output: AudioNode;
  /** A channel index, or undefined to mix every channel. */
  select(channel: number | undefined): void;
  /** Each channel's peak since the last call, 0 to 1. */
  levels(): number[];
  dispose(): void;
}

export function createChannelGraph(context: BaseAudioContext, source: AudioNode, channels: number): ChannelGraph {
  const count = Math.max(1, channels);
  const splitter = context.createChannelSplitter(count);
  const mixer = context.createGain();
  mixer.channelCount = 1;
  mixer.channelCountMode = 'explicit';
  // Analysers are only rendered while something pulls on them.
  const silent = context.createGain();
  silent.gain.value = 0;
  silent.connect(context.destination);
  source.connect(splitter);

  const gains: GainNode[] = [];
  const analysers: AnalyserNode[] = [];
  for (let channel = 0; channel < count; channel++) {
    const gain = context.createGain();
    splitter.connect(gain, channel);
    gain.connect(mixer);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    splitter.connect(analyser, channel);
    analyser.connect(silent);
    gains.push(gain);
    analysers.push(analyser);
  }

  const samples = new Float32Array(256);
  return {
    channels: count,
    output: mixer,
    select(channel) {
      const only = channel !== undefined && channel >= 0 && channel < count ? channel : undefined;
      gains.forEach((gain, index) =>
        gain.gain.setTargetAtTime(only === undefined ? 1 / count : index === only ? 1 : 0, context.currentTime, 0.01),
      );
    },
    levels() {
      return analysers.map((analyser) => {
        analyser.getFloatTimeDomainData(samples);
        let peak = 0;
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
        return peak;
      });
    },
    dispose() {
      source.disconnect(splitter);
      for (const node of [splitter, mixer, silent, ...gains, ...analysers]) node.disconnect();
    },
  };
}

type CaptureConstraints = MediaTrackConstraints & { latency?: ConstrainDouble };

/** How many channels the browser opens, when asked for all of them. */
export const allChannels: ConstrainULong = { ideal: 32 };

export interface ChannelMeter {
  channels: number;
  levels(): number[];
  stop(): void;
}

/** Listens to an input device just to show its channels' levels. */
export async function openChannelMeter(deviceId: string | undefined): Promise<ChannelMeter> {
  const audio: CaptureConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: allChannels,
  };
  if (deviceId) audio.deviceId = { exact: deviceId };
  const stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
  const context = new AudioContext({ latencyHint: 'playback' });
  try {
    await context.resume();
    const source = context.createMediaStreamSource(stream);
    const channels = stream.getAudioTracks()[0]?.getSettings().channelCount ?? source.channelCount;
    const graph = createChannelGraph(context, source, channels);
    return {
      channels: graph.channels,
      levels: () => graph.levels(),
      stop() {
        graph.dispose();
        stream.getTracks().forEach((track) => track.stop());
        void context.close();
      },
    };
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
    throw error;
  }
}

/**
 * Renders a two-channel signal, 0.5 on the left and silence on the right,
 * through the graph with one channel chosen, and returns the output's level.
 * The browser tests use it to prove each choice hears what it should.
 */
export async function renderChannelChoice(channel: number | undefined): Promise<number> {
  const rate = 44_100;
  const frames = rate / 5;
  const context = new OfflineAudioContext(1, frames, rate);
  const buffer = context.createBuffer(2, frames, rate);
  buffer.getChannelData(0).fill(0.5);
  const source = context.createBufferSource();
  source.buffer = buffer;
  const graph = createChannelGraph(context, source, 2);
  graph.select(channel);
  graph.output.connect(context.destination);
  source.start();
  const output = (await context.startRendering()).getChannelData(0);
  // After the gain change has settled.
  return output[frames - 1] ?? 0;
}
