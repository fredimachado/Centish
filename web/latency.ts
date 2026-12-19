/**
 * A loopback latency probe. A worklet emits short click bursts and notes the
 * sample frame of each; when a burst comes back on its input (an output
 * cabled to an input, or a speaker heard by a microphone) it notes that frame
 * too. Both come from the same clock, so the difference is the whole round
 * trip the browser adds: capture, processing and playback, in whole samples.
 */

export interface ProbeOptions {
  /** Click bursts to send. Default 6. */
  clicks?: number;
  /** Seconds between bursts, longer than the loop's latency. Default 0.4. */
  intervalSeconds?: number;
  /** Burst level, 0 to 1. Default 0.3. */
  gain?: number;
}

export interface LatencyResult {
  /** Bursts sent, and how many came back. */
  sent: number;
  heard: number;
  /** Round trips in milliseconds, one per burst heard. */
  roundTripsMs: number[];
  medianMs: number | undefined;
  minMs: number | undefined;
  maxMs: number | undefined;
}

const processorName = 'centish-loopback-probe';

const processorSource = `
registerProcessor('${processorName}', class extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { clicks, interval, gain } = options.processorOptions;
    this.total = clicks;
    this.period = Math.round(sampleRate * interval);
    this.gain = gain;
    this.burst = Math.round(sampleRate * 0.004);
    this.start = currentFrame + Math.round(sampleRate * 0.3);
    this.next = this.start;
    this.emitted = 0;
    this.current = null;
    this.clicks = [];
    this.noise = 0;
    this.threshold = 0.01;
    this.finished = false;
  }
  process(inputs, outputs) {
    if (this.finished) return false;
    const out = outputs[0][0];
    const channels = inputs[0];
    for (let i = 0; i < out.length; i++) {
      const frame = currentFrame + i;
      let level = 0;
      for (const channel of channels) {
        const value = Math.abs(channel[i]);
        if (value > level) level = value;
      }
      if (this.emitted < this.total && frame >= this.next) {
        // The noise heard before the first burst sets what counts as one.
        if (this.emitted === 0) this.threshold = Math.max(0.01, this.noise * 8);
        this.current = { start: frame, hit: -1 };
        this.clicks.push(this.current);
        this.emitted++;
        this.next += this.period;
      }
      const click = this.current;
      out[i] = click && frame - click.start < this.burst
        ? this.gain * Math.sin((2 * Math.PI * 2500 * (frame - click.start)) / sampleRate)
        : 0;
      if (click && click.hit < 0 && frame > click.start && level > this.threshold) click.hit = frame;
      if (this.emitted === 0) this.noise += (level - this.noise) * 0.001;
      if (click && this.emitted === this.total && frame - click.start >= this.period) {
        this.finished = true;
        this.port.postMessage({ clicks: this.clicks });
        return false;
      }
    }
    return true;
  }
});
`;

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();

function load(context: BaseAudioContext): Promise<void> {
  let ready = loaded.get(context);
  if (!ready) {
    const url = URL.createObjectURL(new Blob([processorSource], { type: 'text/javascript' }));
    ready = context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    loaded.set(context, ready);
  }
  return ready;
}

function summarize(clicks: { start: number; hit: number }[], sampleRate: number): LatencyResult {
  const roundTripsMs = clicks
    .filter((click) => click.hit >= 0)
    .map((click) => Math.round(((click.hit - click.start) / sampleRate) * 10_000) / 10);
  const sorted = [...roundTripsMs].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    sent: clicks.length,
    heard: roundTripsMs.length,
    roundTripsMs,
    medianMs: sorted.length === 0 ? undefined : sorted.length % 2 ? sorted[middle] : Math.round(((sorted[middle - 1]! + sorted[middle]!) / 2) * 10) / 10,
    minMs: sorted[0],
    maxMs: sorted.at(-1),
  };
}

/**
 * The probe's node and the promise of its result. Connect the node's output
 * to the loop (and to the destination, or it is never rendered) and the loop's
 * return to its input; the result settles after the last burst.
 */
export async function createLatencyProbe(context: BaseAudioContext, options: ProbeOptions = {}) {
  await load(context);
  const node = new AudioWorkletNode(context, processorName, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: {
      clicks: options.clicks ?? 6,
      interval: options.intervalSeconds ?? 0.4,
      gain: options.gain ?? 0.3,
    },
  });
  const result = new Promise<LatencyResult>((resolve, reject) => {
    node.port.onmessage = (event: MessageEvent<{ clicks: { start: number; hit: number }[] }>) =>
      resolve(summarize(event.data.clicks, context.sampleRate));
    node.onprocessorerror = () => reject(new Error('The latency probe stopped.'));
  });
  return { node, result };
}

/** Measures the probe through a software loop with a known delay: the meter's own check. */
export async function measureSoftwareLoop(delaySeconds: number, options: ProbeOptions = {}): Promise<LatencyResult> {
  const sampleRate = 44_100;
  const seconds = 0.3 + (options.clicks ?? 6) * (options.intervalSeconds ?? 0.4) + 0.6;
  const context = new OfflineAudioContext(1, Math.ceil(seconds * sampleRate), sampleRate);
  const { node, result } = await createLatencyProbe(context, options);
  const delay = context.createDelay(1);
  delay.delayTime.value = delaySeconds;
  node.connect(delay).connect(node);
  node.connect(context.destination);
  const [measured] = await Promise.all([result, context.startRendering()]);
  return measured;
}

export interface LoopbackOptions extends ProbeOptions {
  inputDeviceId?: string;
  outputDeviceId?: string;
}

/**
 * Measures the browser's real round trip: clicks out of the chosen output, and
 * back in through the chosen input (a cable from an interface output to one of
 * its inputs, or a microphone that hears the speaker).
 */
export async function measureLoopback(options: LoopbackOptions = {}): Promise<LatencyResult> {
  const context = new AudioContext({ latencyHint: 'interactive' });
  let stream: MediaStream | undefined;
  try {
    if (options.outputDeviceId && 'setSinkId' in context) {
      await (context as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(options.outputDeviceId);
    }
    const audio: MediaTrackConstraints & { latency?: ConstrainDouble } = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      latency: { ideal: 0 },
    };
    if (options.inputDeviceId) audio.deviceId = { exact: options.inputDeviceId };
    stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
    await context.resume();
    const { node, result } = await createLatencyProbe(context, options);
    context.createMediaStreamSource(stream).connect(node);
    node.connect(context.destination);
    return await result;
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
    await context.close();
  }
}
