import type { Page } from '@playwright/test';

// The sound of the web build, for the impulse responses' tests: every sample the
// amp's worklet puts out, and the audio's own clock to wait by. It needs no
// output device: a machine without one, or one that loses it, plays all the same.

export type PlaybackProbe = {
  sampleRate: number;
  frames: number;
  /** Stretches where the sound was missing: silent, never rendered or a repeat of what was just heard. */
  gaps: number;
  longestGapFrames: number;
  /** Times the sound was made so late that a device would have run out of it. */
  missedDeadlines: number;
};

/** What the page keeps of the sound. */
interface Recording {
  context: BaseAudioContext;
  /** How this browser plays without a device. */
  clock: string;
  /** The recorder, once it runs, and what the test can shut it with. */
  recorder?: AudioWorkletNode;
  gate?: GainNode;
  /** The left output, and of each quantum of it when it was made (ms) and which frame it begins at. */
  samples: Float32Array;
  frames: number;
  times: number[];
  starts: number[];
  /** The frame the next `measurePlayback` begins at, and how late a quantum was due until then (ms). */
  mark: number;
  due: number;
}
type Listening = Window & { recording?: Recording };

const QUANTUM = 128;

/** Longer than any test: what an offline context is to render. */
const SECONDS = 120;

/** The names the page's functions share with this file's. */
type Setup = { sampleRate: number; seconds: number; quantum: number };

function install({ sampleRate, seconds, quantum }: Setup) {
  const Live = window.AudioContext as typeof AudioContext | undefined;
  if (!Live) return;
  const Node = window.AudioWorkletNode;
  const worklets = `
    // Quanta in lots of 8, each as late as it was made.
    registerProcessor('recorder', class extends AudioWorkletProcessor {
      constructor() {
        super();
        this.begin();
        this.port.onmessage = ({ data: until }) => { this.stall = until; };
      }
      begin() { this.lot = { samples: new Float32Array(${8 * quantum}), times: [], starts: [] }; }
      process([[left]]) {
        if (this.stall) { for (const end = Date.now() + this.stall; Date.now() < end;); this.stall = 0; }
        const { samples, times, starts } = this.lot;
        if (left) samples.set(left, times.length * ${quantum});
        times.push(Date.now());
        starts.push(currentFrame);
        if (times.length === 8) { this.port.postMessage(this.lot, [samples.buffer]); this.begin(); }
        return true;
      }
    });
    // Holds an offline context, which renders as fast as it can, to the clock.
    registerProcessor('pacer', class extends AudioWorkletProcessor {
      process() {
        this.start ??= Date.now() - 1000 * currentFrame / sampleRate;
        while (Date.now() < this.start + 1000 * currentFrame / sampleRate);
        return true;
      }
    });`;

  window.AudioContext = function () {
    // Chromium plays into no device, by a clock of its own. Firefox needs a device
    // to play at all, but takes messages while it renders offline.
    const silent = 'setSinkId' in Live.prototype;
    const offline = !silent && navigator.userAgent.includes('Firefox');
    const context = offline
      ? new OfflineAudioContext(2, seconds * sampleRate, sampleRate)
      : new Live({ sampleRate, ...(silent && { sinkId: { type: 'none' } }) });
    const recording: Recording = {
      context, clock: offline ? 'offline, paced' : silent ? 'no sink' : 'the default device',
      samples: new Float32Array(seconds * sampleRate), frames: 0, times: [], starts: [], mark: 0, due: Infinity,
    };
    (window as Listening).recording = recording;
    const resume = 'startRendering' in context
      ? async () => { void context.startRendering(); }
      : context.resume.bind(context);
    let ready: Promise<void> | undefined;
    // The editor waits for it before it makes the amp's node.
    context.resume = () => ready ??= (async () => {
      const url = URL.createObjectURL(new Blob([worklets], { type: 'text/javascript' }));
      await context.audioWorklet.addModule(url);
      const recorder = new Node(context, 'recorder', {
        numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'discrete',
      });
      recorder.port.onmessage = ({ data }: MessageEvent<Pick<Recording, 'samples' | 'times' | 'starts'>>) => {
        recording.samples.set(data.samples, recording.frames);
        recording.frames += data.samples.length;
        recording.times.push(...data.times);
        recording.starts.push(...data.starts);
      };
      recording.recorder = recorder;
      recording.gate = context.createGain();
      recording.gate.connect(recorder).connect(context.destination);
      if (offline) new Node(context, 'pacer').connect(context.destination);
      await resume();
    })();
    if (offline) Object.assign(context, { close: async () => {} });
    return context;
  } as unknown as typeof AudioContext;

  // The loop begins where the page's clock is, which is somewhere else each time.
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function () { start.call(this, 0, 0); };

  window.AudioWorkletNode = class extends Node {
    constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
      super(context, name, options);
      if (name === 'soundor-processor') this.connect((window as Listening).recording!.gate!);
    }
  };
}

/** Makes the page play as the tests can hear it, at this rate. Before it is opened. */
export async function listen(page: Page, sampleRate = 48_000): Promise<void> {
  await page.addInitScript(install, { sampleRate, seconds: SECONDS, quantum: QUANTUM });
}

/** A 32-bit float WAV of one or two equally long channels. */
export function wav(rate: number, left: Float32Array, right?: Float32Array) {
  const width = right ? 2 : 1;
  const samples = Float32Array.from({ length: width * left.length },
    (_, i) => (right && i % 2 ? right : left)[Math.floor(i / width)]!);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + 4 * samples.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(3, 20); header.writeUInt16LE(width, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(4 * width * rate, 28); header.writeUInt16LE(4 * width, 32);
  header.writeUInt16LE(32, 34); header.write('data', 36); header.writeUInt32LE(4 * samples.length, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

/** What Play loops instead of the demo's guitar. */
export const feed = (page: Page, signal: Float32Array, sampleRate = 48_000) =>
  page.route('**/dry-di-*.wav', route => route.fulfill({ contentType: 'audio/wav', body: wav(sampleRate, signal) }));

/** What was going on when a test did not hear what it waited for. */
const situation = (page: Page) => page.evaluate(async () => {
  const recording = (window as Listening).recording;
  const devices = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
  return JSON.stringify({
    context: recording ? recording.context.state : 'never made',
    clock: recording?.clock,
    currentTime: recording?.context.currentTime,
    heardSeconds: recording && recording.frames / recording.context.sampleRate,
    sampleRate: recording?.context.sampleRate,
    outputDevices: devices.filter(device => device.kind === 'audiooutput').length,
    meters: ['Input peak', 'Output peak'].map(name =>
      `${name}: ${document.querySelector(`[aria-label="${name}"]`)?.getAttribute('aria-valuenow')}`),
  });
});

/** How many frames have been heard since the page opened. */
export const heardFrames = (page: Page) => page.evaluate(() => (window as Listening).recording?.frames ?? 0);

/**
 * The loudest sample, in dB, of each 240 frames of the next `seconds` of sound: not
 * of the time they take, but of the sound itself. From frame `begin` on, if given:
 * what an action does to the sound may be there before the action returns.
 */
export async function levels(page: Page, seconds: number, begin?: number): Promise<number[]> {
  try {
    const from = begin ?? await heardFrames(page);
    const stretch = await page.waitForFunction(({ from, seconds }) => {
      const recording = (window as Listening).recording;
      if (!recording) return null;
      // Whole ones: a shorter last one could miss the note's peak.
      const end = from + 240 * Math.ceil(seconds * recording.context.sampleRate / 240);
      if (recording.frames < end) return null;
      const peaks: number[] = [];
      for (let at = from; at < end; at += 240) {
        let peak = 0;
        for (let i = at; i < at + 240; i += 1) peak = Math.max(peak, Math.abs(recording.samples[i]!));
        peaks.push(20 * Math.log10(Math.max(1e-10, peak)));
      }
      return peaks;
    }, { from, seconds }, { timeout: 20_000 });
    return (await stretch.jsonValue())!;
  } catch (error) {
    throw new Error(`Heard no ${seconds} s of sound: ${await situation(page)}`, { cause: error });
  }
}

/** The loudest of them. */
export const loudest = async (page: Page, seconds: number, begin?: number) =>
  Math.max(...await levels(page, seconds, begin));

/** Until the sound is louder than `above` dB, or quieter than `below`. Fails with what it heard instead. */
export async function hear(page: Page, { above = -Infinity, below = Infinity }: { above?: number; below?: number }) {
  const levels: number[] = [];
  // Of the sound, not of the test: a slow machine makes it as much later.
  for (let i = 0; i < 200; i += 1) {
    const level = await loudest(page, 0.05);
    if (level > above && level < below) return;
    levels.push(Math.round(level));
  }
  throw new Error(`Not between ${above} and ${below} dB in 10 s of sound, last ${levels.slice(-10)}: ${await situation(page)}`);
}

/** The first `frames` samples of the sound, from the first that is not silent. */
export async function opening(page: Page, frames: number): Promise<number[]> {
  try {
    const found = await page.waitForFunction(frames => {
      const recording = (window as Listening).recording;
      const first = recording?.samples.findIndex(sample => sample !== 0) ?? -1;
      if (!recording || first < 0 || recording.frames < first + frames) return null;
      return [...recording.samples.slice(first, first + frames)];
    }, frames, { timeout: 20_000 });
    return (await found.jsonValue())!;
  } catch (error) {
    throw new Error(`Heard no beginning of ${frames} samples: ${await situation(page)}`, { cause: error });
  }
}

/** Leaves out so many frames of the sound, a moment from now. */
export const leaveOut = (page: Page, frames: number) => page.evaluate(frames => {
  const { context, gate } = (window as Listening).recording!;
  // Half a frame early: a time rounded up would be a frame late.
  const from = Math.ceil((context.currentTime + 0.1) * context.sampleRate) - 0.5;
  gate!.gain.setValueAtTime(0, from / context.sampleRate);
  gate!.gain.setValueAtTime(1, (from + frames) / context.sampleRate);
}, frames);

/**
 * Writes two faults into what was heard last, which no browser makes to order: a
 * quantum that comes twice, and two that were never rendered.
 */
export const damage = (page: Page) => page.evaluate(quantum => {
  const { samples, starts, times, frames, context: { sampleRate } } = (window as Listening).recording!;
  const last = frames / quantum;
  samples.copyWithin((last - 60) * quantum, (last - 61) * quantum, (last - 60) * quantum);
  // Their time passes all the same: what comes after them is not early.
  for (let i = last - 30; i < last; i += 1) {
    starts[i]! += 2 * quantum;
    times[i]! += 2000 * quantum / sampleRate;
  }
}, QUANTUM);

/** Holds the audio thread up once, for so many milliseconds. */
export const holdUp = (page: Page, milliseconds: number) =>
  page.evaluate(until => { (window as Listening).recording!.recorder!.port.postMessage(until); }, milliseconds);

/**
 * What the sound was like since the last call, or since it began. Of a sound that
 * is never still, as a steady note: silence is a gap here. What the audio thread
 * made is all it knows of, not what a device played.
 */
export async function measurePlayback(page: Page): Promise<PlaybackProbe> {
  const probe = await page.evaluate(quantum => {
    const recording = (window as Listening).recording;
    if (!recording) return null;
    const { samples, starts, times, context: { sampleRate } } = recording;
    const [from, to] = [recording.mark, recording.frames];
    recording.mark = to;
    /** -120 dB, and the shortest stretch of it that no note passes through. */
    const [silent, shortest] = [1e-6, 32];
    /** What a device has in hand: two buffers of 10 ms. */
    const spare = 20;
    let [gaps, longestGapFrames, missedDeadlines, gap] = [0, 0, 0, 0];
    const close = () => {
      if (gap >= shortest) { gaps += 1; longestGapFrames = Math.max(longestGapFrames, gap); }
      gap = 0;
    };
    // From the last call on: the first quantum since may be the late one.
    let { due } = recording;
    for (let at = from; at < to; at += quantum) {
      const n = at / quantum;
      const late = times[n]! - 1000 * starts[n]! / sampleRate;
      // Once it has run out, a device goes on from there.
      if (late > due + spare) { missedDeadlines += 1; due = late; }
      due = Math.min(due, late);
      if (at > 0) gap += Math.max(0, starts[n]! - starts[n - 1]! - quantum);
      const now = samples.subarray(at, at + quantum);
      const again = at > 0 && now.every((sample, i) => sample === samples[at - quantum + i]);
      for (const sample of now) {
        if (again || Math.abs(sample) < silent) gap += 1;
        else close();
      }
    }
    close();
    recording.due = due;
    return { sampleRate, frames: to - from, gaps, longestGapFrames, missedDeadlines };
  }, QUANTUM);
  if (!probe?.frames) throw new Error(`No sound to measure: ${await situation(page)}`);
  return probe;
}
