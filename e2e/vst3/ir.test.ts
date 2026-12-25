import { readSnapshot } from '@soundor/core/state';
import type { Vst3Plugin } from '@soundor/driver/vst3';
import type { PluginState, Vst3Host } from '@soundor/vst3-host';
import { launchHost, launchPlugin, rms, sine } from '@soundor/vitest-e2e';
import { expect, test } from 'vitest';
import { session080B } from './fixtures/centish-0.8.0-b';
import { sessionSchema2B } from './fixtures/centish-schema-2-b';
import { sessionSchema3B } from './fixtures/centish-schema-3-b';

// Impulse responses embedded in the session, recalled by the Debug VST3 with
// no editor and no file. The responses are made here.
const rate = 48000;
const input = sine(146.83, { seconds: 0.25, amplitude: 0.18 });

/** A state field's value, as lib/src/ir.rs packs it. */
function pack(name: string, samples: Float32Array, at = rate) {
  const bits = [...new Uint32Array(samples.buffer, samples.byteOffset, samples.length)];
  let hash = 0x811c9dc5;
  for (const word of [at, ...bits])
    for (let shift = 0; shift < 32; shift += 8) hash = Math.imul(hash ^ ((word >>> shift) & 255), 0x01000193);
  const text = Buffer.from(name);
  const padded = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4)]);
  const words = Array.from({ length: padded.length / 4 }, (_, i) => padded.readUInt32LE(4 * i));
  return [1, at, Math.max(hash >>> 0, 1), text.length, ...words, ...bits];
}

function response(length: number, seed: number) {
  return Float32Array.from({ length }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return 0.1 * (seed / 2 ** 31 - 1) * Math.exp((-7 * i) / length);
  });
}

const unit = pack('Unit', Float32Array.of(1));
const long = pack('Long', response(9600, 1));
const other = pack('Other 44.1', response(6000, 2), 44100);

const parse = (saved: PluginState) => readSnapshot(Buffer.from(saved.component).toString('utf8'));

interface Cabinets {
  irLeft?: number[]; irRight?: number[]; irLinked?: boolean;
  /** Tenths of a dB. */
  irLeftTrim?: number; irRightTrim?: number;
  irStereo?: boolean;
}
const none = { irLeft: [], irRight: [], irLeftTrim: 0, irRightTrim: 0, irLinked: true, irStereo: false } satisfies Cabinets;

/** A saved document as JSON: `readSnapshot` would refuse one a test has damaged. */
interface Document { schema: number; parameters: Record<string, unknown>; state: Record<string, unknown> }

/** This saved state, with its document changed. */
function changed(saved: PluginState, change: (document: Document) => void): PluginState {
  const document = JSON.parse(Buffer.from(saved.component).toString('utf8'));
  change(document);
  return { component: Buffer.from(JSON.stringify(document)), controller: saved.controller };
}

/** The host's own saved state, with these responses in it. */
const session = async (host: Vst3Host, state: Cabinets) =>
  changed(await host.getState(), document => Object.assign(document.state, state));

/** One changed sample, and the id of the whole response. */
const damaged = (words: number[]) => words.map((word, i) => i === 500 ? (word ^ 1) >>> 0 : word);

/** Presses a button of the strip, or the switch that links and unlinks. */
const press = (plugin: Vst3Plugin, action: string) => (/ink cabinets$/.test(action)
  ? plugin.getByRole('togglebutton', { name: 'Link cabinets', exact: true })
  : plugin.getByRole('button', { name: action, exact: true })).click();

/** Presses L or R in the strip: the input below it has two of the same name. */
async function show(plugin: Vst3Plugin, side: 'L' | 'R') {
  const sides = plugin.getByRole('radiogroup', { name: 'Cabinet side', exact: true });
  const { width, height } = await sides.getBounds();
  await sides.click({ position: { x: width * (side === 'L' ? 0.25 : 0.75), y: height / 2 } });
}

const first = async (host: Vst3Host, frames = input.length) =>
  (await host.process({ inputs: [[input.subarray(0, frames)]] })).outputs[0]!;

/** The last tenth of a second of five parts, `then` restored after the first. */
async function play(host: Vst3Host, state: PluginState, then?: PluginState) {
  await host.recreate();
  await host.setState(state);
  await host.reset();
  await first(host);
  if (then) await host.setState(then);
  for (let part = 1; part < 4; part += 1) await first(host);
  return (await first(host)).map(channel => channel.slice(-4800));
}

/** The first quarter of a second, the session restored before activation as for an offline render. */
async function fromTheStart(host: Vst3Host, state: PluginState) {
  await host.recreate();
  await host.setState(state);
  await host.configure({ sampleRate: rate, blockSize: 512, processMode: 'offline' });
  return first(host);
}

const off = (a: Float32Array, b: Float32Array) => rms(a.map((v, i) => v - b[i]!)) / rms(b);

test('a restored response plays from the very first block, restored before or after activation', async () => {
  const cabOff = await launchHost();
  await cabOff.parameter('Cab').set(0);
  await cabOff.parameter('Double').set(1);
  await cabOff.reset();
  const direct = await first(cabOff);

  const host = await launchHost();
  await host.parameter('Double').set(1);
  const saved = await session(host, { irLeft: unit });
  // As a DAW does it live: the plugin is active and gets another session.
  await host.recreate();
  await host.setState(saved);
  const live = await first(host);
  // As a DAW does it offline: state first, then activation, then the render.
  await host.recreate();
  await host.setState(saved);
  await host.configure({ sampleRate: rate, blockSize: 512, processMode: 'offline' });
  const offline = await first(host);
  for (const side of [0, 1]) {
    // The unit impulse is the amp without its cabinet: the first sample on, no latency.
    expect(offline[side]).toEqual(direct[side]);
    expect(live[side]).toEqual(direct[side]);
  }
  // No latency; the tail is the amp's half second and the response's one sample.
  expect(await host.getLatency()).toEqual({ latencySamples: 0, tailSamples: 24001 });
  expect(await cabOff.getLatency()).toEqual({ latencySamples: 0, tailSamples: 24000 });
});

// A host each: what the plugin was prepared at counts for its whole process.
test.each([48000, 47952, 44100 / 1.001])('responses restored while playing at %d Hz are heard with no editor', async sampleRate => {
  const host = await launchHost({ sampleRate });
  await host.parameter('Double').set(1);
  const builtIn = await host.getState();
  const saved = await session(host, { irLeft: long, irRight: other, irLinked: false });
  const live = await play(host, builtIn, saved);
  const wanted = await play(host, saved);
  const before = await play(host, builtIn);
  for (const side of [0, 1]) {
    expect(off(live[side]!, wanted[side]!)).toBeLessThan(1e-3);
    expect(off(before[side]!, wanted[side]!)).toBeGreaterThan(0.1);
  }
});

test('a damaged response restored over a playing one leaves the built-in cabinet', async () => {
  const host = await launchHost();
  const builtIn = await host.getState();
  const saved = await session(host, { irLeft: long });
  const wanted = await play(host, builtIn);
  expect(off((await play(host, saved))[0]!, wanted[0]!)).toBeGreaterThan(0.1);
  // The first has the id of the one that plays, the others the id their samples give.
  for (const [why, irLeft] of Object.entries({
    changed: damaged(long),
    silent: pack('Silent', new Float32Array(100)),
    'too long for its rate': pack('Long', response(1601, 1), 8000),
  })) {
    const heard = await play(host, saved, await session(host, { irLeft }));
    expect(off(heard[0]!, wanted[0]!), why).toBeLessThan(1e-3);
  }
});

test('a trim is heard from the first block, in any change of the session, and not from a damaged one', async () => {
  const host = await launchHost();
  await host.parameter('Double').set(1);
  const builtIn = await host.getState();
  const both = { irLeft: long, irRight: other, irLinked: false };
  const recorded = await session(host, both);
  const trimmed = await session(host, { ...both, irLeftTrim: -60, irRightTrim: 120 });
  // The same responses, recorded that much quieter and louder.
  const louder = (length: number, seed: number, dB: number) => response(length, seed).map(x => x * 10 ** (dB / 20));
  const same = await session(host, {
    ...both, irLeft: pack('Long', louder(9600, 1, -6)), irRight: pack('Other', louder(6000, 2, 12), 44100),
  });
  const start = (state: PluginState) => fromTheStart(host, state);
  const [y, wanted, plain] = [await start(trimmed), await start(same), await start(recorded)];
  for (const side of [0, 1]) {
    expect(off(y[side]!, wanted[side]!)).toBeLessThan(1e-4);
    expect(off(plain[side]!, wanted[side]!)).toBeGreaterThan(0.1);
  }
  // Out of range: a level nobody could have set.
  for (const trim of [-361, 121, 3000])
    expect(await start(await session(host, { ...both, irLeftTrim: trim, irRightTrim: trim }))).toEqual(plain);

  // Restored while playing: a trim alone, another response with its own, and none.
  await host.configure({ sampleRate: rate, blockSize: 512, processMode: 'realtime' });
  const linked = await session(host, { ...both, irLeft: other, irLinked: true, irLeftTrim: -90, irRightTrim: 120 });
  for (const [before, after] of [[recorded, trimmed], [trimmed, linked], [linked, builtIn]] as const) {
    const [live, wanted, old] = [await play(host, before, after), await play(host, after), await play(host, before)];
    for (const side of [0, 1]) {
      expect(off(live[side]!, wanted[side]!)).toBeLessThan(1e-3);
      // The amp's compressor evens out most of a trim.
      expect(off(old[side]!, wanted[side]!)).toBeGreaterThan(0.02);
    }
  }
}, 30_000);

test('a stereo pair, whole, damaged or contradictory, plays before and after activation and is saved as it was', async () => {
  const host = await launchHost();
  await host.parameter('Double').set(1);
  const pair = { irLeft: long, irRight: other, irLinked: false, irStereo: true, irLeftTrim: -60, irRightTrim: 120 };
  // What each plays, said with two separate sides.
  const apart = { ...none, irLinked: false };
  const rows: [string, Cabinets, Cabinets][] = [
    ['whole', pair, { ...apart, irLeft: long, irRight: other, irLeftTrim: -60, irRightTrim: -60 }],
    ['damaged right', { ...pair, irRight: damaged(other) }, { ...apart, irLeft: long, irLeftTrim: -60 }],
    ['damaged left', { ...pair, irLeft: damaged(long) }, { ...apart, irRight: other, irRightTrim: -60 }],
    ['empty left', { ...pair, irLeft: [] }, { ...apart, irRight: other, irRightTrim: -60 }],
    ['linked too', { ...pair, irLinked: true }, { ...apart, irLeft: long, irRight: long, irLeftTrim: -60, irRightTrim: -60 }],
    ['impossible trim', { ...pair, irLeftTrim: 3000 }, { ...apart, irLeft: long, irRight: other }],
  ];
  const separate = await session(host, { ...apart, irLeft: other, irRight: long });
  for (const [why, cabinets, same] of rows) {
    const [state, wanted] = [await session(host, cabinets), await session(host, same)];
    const start = await fromTheStart(host, state);
    // Saved as it was restored, and again the same from that.
    const saved = await host.getState();
    expect(parse(saved).state, why).toMatchObject(cabinets);
    expect(start, why).toEqual(await fromTheStart(host, wanted));
    expect(await fromTheStart(host, saved), why).toEqual(start);

    await host.configure({ sampleRate: rate, blockSize: 512, processMode: 'realtime' });
    const [live, settled] = [await play(host, separate, state), await play(host, wanted)];
    for (const side of [0, 1]) expect(off(live[side]!, settled[side]!), why).toBeLessThan(1e-3);
  }
}, 60_000);

test('damaged restore preserves valid fields', async () => {
  const host = await launchHost();
  // Both setups of A/B, a preset and settings of its own.
  await host.setState(changed(sessionSchema3B(), document => {
    Object.assign(document.parameters, { cab: true, double: true });
  }));
  const cabinets = { ...none, irLeft: long, irRight: other, irLinked: false, irLeftTrim: -35, irRightTrim: 12 };
  await host.setState(await session(host, cabinets));
  const whole = await host.getState();
  const { parameters, preset, state } = parse(whole);
  expect(state).toMatchObject({ ...cabinets, compareSide: 'b', compareOther: { volume: 4 } });
  const rename = (from: string, to: string) => ({ state }: Document) => {
    state[to] = state[from];
    delete state[from];
  };
  const set = (values: Record<string, unknown>) => ({ state }: Document) => void Object.assign(state, values);
  const text = long.map((word, i) => i === 500 ? 'x' : word);
  const tooLong = [...long, ...new Array<number>(38435 - long.length).fill(0)];
  // What Soundor makes of the damaged field, and nothing else; then what is heard, where that is not the same.
  const rows: [string, (document: Document) => void, Record<string, unknown>, Cabinets?][] = [
    ['response of another type', set({ irLeft: 'gone' }), { irLeft: [] }],
    ['response missing', ({ state }) => { delete state.irLeft; }, { irLeft: [] }],
    ['response named in another case', rename('irLeft', 'IRLeft'), { irLeft: [] }],
    ['text among the samples', set({ irLeft: text }), { irLeft: long.map((word, i) => i === 500 ? 0 : word) }, { irLeft: [] }],
    ['response too long', set({ irLeft: tooLong }), { irLeft: tooLong.slice(0, 38434) }, { irLeft: [] }],
    ['changed sample', set({ irRight: damaged(other) }), { irRight: damaged(other) }, { irRight: [] }],
    ['trim of another type', set({ irLeftTrim: 'loud' }), { irLeftTrim: 0 }],
    ['trim in between', set({ irLeftTrim: -34.6 }), { irLeftTrim: -35 }],
    ['trim beyond its type', set({ irRightTrim: 1e6 }), { irRightTrim: 32767 }, { irRightTrim: 0 }],
    ['link of another type', set({ irLinked: 'no' }), { irLinked: true }],
    ['pair of another type', set({ irStereo: 1 }), { irStereo: false }],
    ['pair missing', ({ state }) => { delete state.irStereo; }, {}],
    ['unknown fields', set({ irFuture: [1, 2], IRSTEREO: true }), {}],
    ['other setup of another type', set({ compareOther: 5 }), { compareOther: null }],
  ];
  for (const [why, damage, repaired, heard = {}] of rows) {
    const start = await fromTheStart(host, changed(whole, damage));
    const saved = await host.getState();
    expect(parse(saved), why).toMatchObject({ parameters, preset });
    expect(parse(saved).state, why).toEqual({ ...state, ...repaired });
    const same = changed(whole, set({ ...repaired, ...heard }));
    expect(start, why).toEqual(await fromTheStart(host, same));
  }
  // A damaged setting leaves both responses, too.
  await host.setState(changed(whole, document => {
    Object.assign(document.parameters, { volume: 'x', gate: 99 });
    delete document.parameters.spread;
  }));
  expect(parse(await host.getState()).state).toEqual(state);

  // Nor does an open editor write what it was not told to.
  const plugin = await launchPlugin();
  await plugin.host.setState(changed(whole, set({ irLinked: true, irStereo: true, irRight: damaged(other), irLeftTrim: 3000 })));
  await expect(plugin.getByText('Long', { exact: true })).toBeVisible();
  await first(plugin.host);
  expect(parse(await plugin.host.getState()).state)
    .toEqual({ ...state, irLinked: true, irStereo: true, irRight: damaged(other), irLeftTrim: 3000 });
}, 60_000);

test('the right voice wakes at a trim restored while Double was off', async () => {
  const host = await launchHost();
  const both = { irLeft: long, irRight: other, irLinked: false };
  const [late, always] = [await session(host, { ...both, irRightTrim: 60 }), await session(host, { ...both, irRightTrim: -120 })];
  const wake = async (state: PluginState) => {
    await host.recreate();
    await host.setState(state);
    await host.reset();
    await first(host);
    await host.setState(always);
    await first(host);
    await host.parameter('Double').set(1);
    return first(host);
  };
  const woken = await wake(late);
  expect(woken).toEqual(await wake(always));
  expect(woken[1]).not.toEqual(woken[0]);
});

test('the tail lasts as long as the longest response still sounding', async () => {
  // Its nearest float is lower: too short by one of the convolution's blocks.
  const sampleRate = 48518.704;
  const host = await launchHost({ sampleRate });
  const builtIn = await host.getState();
  const longest = await session(host, { irLeft: pack('Longest', response(1600, 1), 8000) });
  const brief = await session(host, { irLeft: unit, irLeftTrim: -60 });
  // Resampled, a response starts four of its own samples later.
  const samples = (seconds: number, ir = 0) => Math.floor(sampleRate * seconds) + ir;
  const [none, one, all] = [samples(0.5), samples(0.5, Math.ceil(5 * sampleRate / rate)), samples(0.5, Math.ceil(1604 * sampleRate / 8000))];
  const tail = async () => (await host.getLatency()).tailSamples;
  // The host cuts seconds down to whole samples.
  const lasts = async (wanted: number) => {
    expect(await tail()).toBeGreaterThanOrEqual(wanted);
    expect(await tail()).toBeLessThanOrEqual(wanted + 1);
  };
  await host.recreate();
  await host.setState(longest);
  await host.configure({ sampleRate, blockSize: 512 });
  await lasts(all);
  await first(host);
  await lasts(all);
  // Both are heard for 20 ms, 970 samples.
  for (const [state, wanted] of [[brief, one], [longest, all], [builtIn, none]] as const) {
    await host.setState(state);
    await first(host, 256);
    await lasts(all);
    await first(host, 2048);
    await lasts(wanted);
  }
});

test('both responses, their trims, the link and Cab survive saving and a new instance', async () => {
  const host = await launchHost();
  await host.parameter('Double').set(1);
  const cabinets = { irLeft: long, irRight: other, irLeftTrim: -35, irRightTrim: 12, irLinked: false };
  await host.setState(await session(host, cabinets));
  await host.reset();
  const before = await first(host);
  const saved = await host.getState();
  expect(parse(saved).state).toMatchObject(cabinets);

  const fresh = await launchHost();
  await fresh.setState(saved);
  await fresh.reset();
  const after = await first(fresh);
  expect(after[0]).toEqual(before[0]);
  expect(after[1]).toEqual(before[1]);
  expect(rms(before[0]!)).toBeGreaterThan(0.005);

  // Another rate resamples both, still with nothing but the session.
  for (const sampleRate of [44100, 96000]) {
    await fresh.configure({ sampleRate });
    const there = await first(fresh);
    expect(rms(there[0]!)).toBeGreaterThan(0.005);
    expect(there[0]).not.toEqual(there[1]);
  }

  await fresh.configure({ sampleRate: rate });
  await fresh.parameter('Cab').set(0);
  await fresh.reset();
  const bypassed = await first(fresh);
  const plain = await launchHost();
  await plain.parameter('Double').set(1);
  await plain.parameter('Cab').set(0);
  await plain.reset();
  expect(bypassed).toEqual(await first(plain));
});

/** This state as an earlier build saved it: of this schema, without the fields it did not have. */
const saved = (schema: number, dropped: string[], state: PluginState) => changed(state, document => {
  document.schema = schema;
  for (const field of dropped) delete document.state[field];
});

test('sessions from before responses open with the built-in cabinet and save again', async () => {
  const host = await launchHost();
  await host.setState(sessionSchema3B());
  expect(parse(await host.getState()).state).toMatchObject(none);
  await host.recreate();
  await host.parameter('Volume').set(0.25);
  // As 0.11.0 saved them, of the schema before responses.
  const old = saved(4, Object.keys(none), await host.getState());
  expect(Object.keys(parse(old).state).toSorted()).toEqual(['compareOther', 'compareSide']);
  await host.recreate();
  const plain = await play(host, await host.getState());
  const heard = await play(host, old);
  expect(off(heard[0]!, plain[0]!)).toBeGreaterThan(0.01);
  const again = await host.getState();
  expect(parse(again).state).toMatchObject(none);
  expect(parse(again).parameters).toEqual(parse(old).parameters);
});

test('old snapshots keep their gain', async () => {
  const host = await launchHost();
  // From releases without responses, by the schema of each.
  for (const [schema, state] of [[1, session080B()], [2, sessionSchema2B()], [3, sessionSchema3B()]] as const) {
    const audible = changed(state, ({ parameters }) => void Object.assign(parameters, { cab: true, double: true }));
    expect(parse(audible).schema).toBe(schema);
    const heard = await fromTheStart(host, audible);
    const again = await host.getState();
    expect(parse(again)).toMatchObject({ schema: 5, state: none });
    expect(await fromTheStart(host, again)).toEqual(heard);
  }
  // From the first builds with responses, which had no trims; then from before pairs.
  await host.recreate();
  await host.parameter('Double').set(1);
  for (const linked of [true, false]) {
    const loaded = { ...none, irLeft: long, irRight: other, irLinked: linked };
    // The right one is not heard while they are linked.
    const recorded = await session(host, { ...loaded, irRight: linked ? [] : other });
    const wanted = await fromTheStart(host, recorded);
    for (const dropped of [['irLeftTrim', 'irRightTrim', 'irStereo'], ['irStereo']]) {
      const before = saved(5, dropped, await session(host, loaded));
      for (const field of dropped) expect(parse(before).state).not.toHaveProperty(field);
      for (let time = 0; time < 2; time += 1) expect(await fromTheStart(host, before)).toEqual(wanted);
      const again = await host.getState();
      expect(parse(again).state).toMatchObject(loaded);
      expect(await fromTheStart(host, again)).toEqual(wanted);
    }
  }
});

test('maximum project round trips', async () => {
  const largest = (seed: number) => pack('n'.repeat(120), response(38400, seed), 192000);
  const cabinets = { irLeft: largest(3), irRight: largest(4), irLinked: false, irStereo: true, irLeftTrim: -360, irRightTrim: -360 };
  expect(cabinets.irLeft.length).toBe(38434);
  const host = await launchHost();
  // Both setups of A/B and the preset each came from.
  await host.setState(changed(sessionSchema3B(), ({ parameters }) => void Object.assign(parameters, { cab: true, double: true })));
  await host.setState(await session(host, cabinets));
  await host.configure({ sampleRate: rate, blockSize: 512, processMode: 'offline' });
  const before = await first(host);
  const saved = await host.getState();
  const document = parse(saved);
  expect(document).toMatchObject({ preset: { id: 'lead' }, state: { ...cabinets, compareSide: 'b', compareOther: { preset: { id: 'clean' } } } });
  // Soundor refuses a document of more than either.
  const values = (value: unknown): number =>
    1 + (value && typeof value === 'object' ? Object.values(value).reduce((sum: number, x) => sum + values(x), 0) : 0);
  const size = [values(document), saved.component.length];
  // 76,978 values in 820 kB when this was written.
  expect(size[0]).toBeLessThan(100_000);
  expect(size[1]).toBeLessThan(8 * 1024 * 1024);

  const fresh = await launchHost();
  expect(await fromTheStart(fresh, saved)).toEqual(before);
  for (const channel of before) expect(rms(channel)).toBeGreaterThan(0.001);
  expect(parse(await fresh.getState())).toEqual(document);
  // An editor has to take it too.
  const plugin = await launchPlugin();
  await plugin.host.setState(saved);
  // Too long for the strip, it is whole for a screen reader.
  await expect(plugin.getByRole('text', { name: `Left cabinet: ${'n'.repeat(120)}`, exact: true })).toBeVisible();
  expect(parse(await plugin.host.getState())).toEqual(document);
}, 30_000);

test('each action of the editor leaves whole cabinets, is heard, and is one step', async () => {
  const plugin = await launchPlugin();
  await plugin.host.parameter('Double').set(1);
  const button = (name: string) => plugin.getByRole('button', { name, exact: true });
  const cabinets = async () => parse(await plugin.host.getState()).state;
  const play = async () => {
    await plugin.host.reset();
    return first(plugin.host);
  };
  const apart = { ...none, irLinked: false };
  const pair = { ...apart, irLeft: long, irRight: other, irStereo: true, irLeftTrim: -60 };
  // What an older build left on the right of linked cabinets is not brought back.
  const hidden = { ...none, irLeft: long, irRight: other, irLeftTrim: -60, irRightTrim: 120 };
  const rows: [string, Cabinets, Cabinets][] = [
    ['Use built-in cabinet', pair, { ...apart, irRight: other, irRightTrim: -60 }],
    ['Link cabinets', pair, { ...none, irLeft: long, irLeftTrim: -60 }],
    ['Reset', pair, none],
    ['Unlink cabinets', hidden, { ...apart, irLeft: long, irRight: long, irLeftTrim: -60, irRightTrim: -60 }],
    ['Use built-in cabinet', hidden, none],
  ];
  for (const [action, before, after] of rows) {
    await plugin.host.setState(await session(plugin.host, after));
    // Reset puts Double back as well.
    await plugin.host.parameter('Double').set(action === 'Reset' ? 0 : 1);
    const wanted = await play();
    await plugin.host.parameter('Double').set(1);
    await plugin.host.setState(await session(plugin.host, before));
    await expect(plugin.getByText('Long', { exact: true })).toBeVisible();
    const old = await play();

    await press(plugin, action);
    await expect.poll(cabinets).toMatchObject(after);
    const heard = await play();
    for (const side of [0, 1]) expect(off(heard[side]!, wanted[side]!), action).toBeLessThan(1e-3);
    const change = Math.max(...[0, 1].map(side => off(heard[side]!, old[side]!)));
    // Unlinked sides sound as the linked ones did.
    if (action === 'Unlink cabinets') expect(change).toBeLessThan(1e-3);
    else expect(change, action).toBeGreaterThan(0.01);
    await button('Undo').click();
    await expect.poll(cabinets).toMatchObject(before);
    expect(await play(), action).toEqual(old);
    await button('Redo').click();
    await expect.poll(cabinets).toMatchObject(after);
  }
}, 90_000);

test('the editor shows the responses, links, clears and undoes, and A/B and presets leave them alone', async () => {
  const plugin = await launchPlugin();
  await plugin.host.setState(await session(plugin.host, { irLeft: long }));
  const button = (name: string) => plugin.getByRole('button', { name, exact: true });
  await expect(plugin.getByText('Long', { exact: true })).toBeVisible();
  const play = async () => {
    await plugin.host.reset();
    return (await first(plugin.host))[0]!;
  };
  const loaded = await play();

  await button('Use built-in cabinet').click();
  await expect(plugin.getByText('Built-in cabinet', { exact: true })).toBeVisible();
  const builtIn = await play();
  expect(rms(builtIn.map((v, i) => v - loaded[i]!)) / rms(loaded)).toBeGreaterThan(0.1);
  await button('Undo').click();
  await expect(plugin.getByText('Long', { exact: true })).toBeVisible();
  expect(await play()).toEqual(loaded);

  await press(plugin, 'Unlink cabinets');
  await show(plugin, 'R');
  // The right side starts as the left's copy.
  await expect(plugin.getByText('Long', { exact: true })).toBeVisible();
  await button('Use built-in cabinet').click();
  expect(await play()).toEqual(loaded);

  await plugin.getByRole('radio', { name: 'B', exact: true }).click();
  await button('Next preset').click();
  const document = parse(await plugin.host.getState());
  expect(document.state).toMatchObject({ irLeft: long, irRight: [], irLinked: false });
}, 30_000);

test('a level is heard while it moves, saved once at the end, and goes with the editor and before a render', async () => {
  const plugin = await launchPlugin();
  const twin = await launchHost();
  const level = plugin.getByRole('adjustable', { name: 'IR level', exact: true });
  await expect(plugin.getByText('Built-in cabinet', { exact: true })).toBeVisible();
  expect(await level.isVisible()).toBe(false);
  const before = await session(plugin.host, { irLeft: long });
  const after = await session(plugin.host, { irLeft: long, irLeftTrim: -360 });
  // Of 100 ms, less than a preview lasts by itself: the editor has to say it again.
  const loudness = async (host: Vst3Host) =>
    20 * Math.log10(rms((await first(host, 4800))[0]!));
  const steady = async (state: PluginState) => {
    await twin.setState(state);
    for (let i = 0; i < 10; i += 1) await first(twin, 4800);
    return loudness(twin);
  };
  const [loud, quiet] = [await steady(before), await steady(after)];
  expect(loud - quiet).toBeGreaterThan(20);
  const heard = (wanted: number) => expect.poll(() => loudness(plugin.host), { interval: 50 }).toBeCloseTo(wanted, 1);
  const trim = async () => parse(await plugin.host.getState()).state['irLeftTrim'];

  /** Holds the control at its lowest. */
  const drag = async () => {
    await expect(level).toBeVisible();
    const box = await level.getBounds();
    const y = box.y + box.height / 2;
    await plugin.pointer.move(box.x + box.width / 2, y);
    await plugin.pointer.down();
    for (let x = 0.4; x > -0.2; x -= 0.1) await plugin.pointer.move(box.x + x * box.width, y);
    await heard(quiet);
    expect(await trim()).toBe(0);
  };
  await plugin.host.setState(before);
  await drag();
  await plugin.pointer.up();
  await expect.poll(trim).toBe(-360);
  await heard(quiet);
  const undo = plugin.getByRole('button', { name: 'Undo', exact: true });
  await undo.click();
  await expect.poll(trim).toBe(0);
  await heard(loud);
  await expect(undo).not.toBeEnabled();

  // A double click on the thumb goes back to 0 dB, as one step.
  await plugin.host.setState(after);
  await heard(quiet);
  const box = await level.getBounds();
  await level.dblclick({ position: { x: 4, y: box.height / 2 } });
  await expect.poll(trim).toBe(0);
  await heard(loud);
  await undo.click();
  await expect.poll(trim).toBe(-360);
  await expect(undo).not.toBeEnabled();
  await plugin.host.setState(before);
  await heard(loud);

  // The editor goes in a drag, and nobody ends the preview: it ends by itself.
  await drag();
  await plugin.host.closeEditor();
  const rest = [];
  for (let i = 0; i < 8; i += 1) rest.push(await loudness(plugin.host));
  for (const value of rest.slice(5)) expect(value).toBeCloseTo(loud, 1);
  expect(await trim()).toBe(0);

  // Rendered at once instead, there is nothing of it from the first sample.
  await plugin.openEditor();
  await drag();
  await plugin.host.closeEditor();
  const render = async (host: Vst3Host) => {
    await host.configure({ sampleRate: rate, blockSize: 512, processMode: 'offline' });
    return first(host);
  };
  await twin.setState(before);
  expect(await render(plugin.host)).toEqual(await render(twin));
}, 60_000);

test('the strip says of the real processing which response is not heard, and why', async () => {
  const plugin = await launchPlugin();
  const { host } = plugin;
  await host.parameter('Double').set(1);
  const status = async () => (await plugin.driver.getTree()).nodes
    .map(node => String(node.accessibility?.['name'] ?? '')).find(name => name.startsWith('Cabinet status: '))?.slice(16) ?? '';
  const says = (wanted: string, playing = true) => expect.poll(async () => {
    // Long enough for a fade, at each look.
    if (playing) await first(host, 4800);
    return status();
  }).toBe(wanted);
  const restore = async (cabinets: Cabinets) => host.setState(await session(host, { ...none, ...cabinets }));
  const apart = { irLeft: long, irRight: other, irLinked: false };
  await says('');
  await restore({ irLeft: long });
  await says('Waiting for audio.', false);
  await says('');
  await restore({ irLeft: damaged(long) });
  await says('Damaged, the built-in plays.');
  await expect(plugin.getByText('Long', { exact: true })).toBeVisible();
  await restore({ ...apart, irRight: damaged(other) });
  await says('Right: Damaged, the built-in plays.');
  await restore({ ...apart, irStereo: true });
  await says('Stereo, one level.');
  await host.parameter('Double').set(0);
  await says('Stereo, one level. Right not heard: Double is off.');
  await host.parameter('Cab').set(0);
  await says('Stereo, one level. Not heard: CAB is off.');
}, 60_000);

test('strip_fits_supported_sizes', async () => {
  const plugin = await launchPlugin({ scale: 1 });
  const { host } = plugin;
  type Box = { x: number; y: number; width: number; height: number };
  // Every box is drawn on whole pixels, so that an edge may be one of them off.
  let pixel = 1;
  const inside = (a: Box, b: Box) => a.x >= b.x - pixel && a.y >= b.y - pixel
    && a.x + a.width <= b.x + b.width + pixel && a.y + a.height <= b.y + b.height + pixel;
  const apart = (a: Box, b: Box) => a.x + a.width <= b.x + pixel || b.x + b.width <= a.x + pixel
    || a.y + a.height <= b.y + pixel || b.y + b.height <= a.y + pixel;
  /** Every text and control of the strip, by what it says. */
  const strip = async () => {
    const { nodes } = await plugin.driver.getTree();
    const under = (node: (typeof nodes)[number], role: string): (typeof nodes)[number] | undefined => {
      const parent = nodes.find(({ ref }) => ref.id === node.parent);
      return parent && (parent.accessibility?.['role'] === role ? parent : under(parent, role));
    };
    const title = nodes.find(node => node.text === 'STUDIO PREAMP')!;
    const whole = nodes.find(node => node.ref.id === title.parent)!;
    const within = (id: string): typeof nodes => nodes.filter(node => node.parent === id)
      .flatMap(node => [node, ...within(node.ref.id)]);
    return { whole: whole.bounds!, nodes: within(whole.ref.id), under };
  };
  const names = {
    letters: 'W'.repeat(120), words: 'Größter Lautsprecher 4×12, 30 cm off axis, '.repeat(3).slice(0, 100), 'no spaces': 'キャビネット'.repeat(6), short: 'V30',
    ordinary: '4x12 V30 SM57 edge',
  };
  const sides = { irLinked: false, irLeftTrim: -360, irRightTrim: -360 };
  for (const [width, height] of [[900, 576], [1200, 768], [2100, 1344], [3600, 2304]] as const) {
    await host.resizeEditor(width, height);
    pixel = 1200 / width + 0.01;
    for (const [kind, name] of Object.entries(names)) {
      const response_ = pack(name, response(4800, 5));
      for (const [what, cabinets, [cab, double]] of [
        ['built-in', none, [1, 0]],
        ['linked', { ...none, irLeft: response_, irLeftTrim: -360 }, [1, 1]],
        ['pair', { ...sides, irLeft: response_, irRight: response_, irStereo: true }, [1, 0]],
        ['damaged', { ...sides, irStereo: false, irLeft: long, irRight: damaged(response_) }, [0, 1]],
      ] as const) {
        // The other names are no other for these.
        if (kind !== 'letters' && (what === 'built-in' || what === 'damaged')) continue;
        const why = `${width} ${kind} ${what}`;
        await host.setState(await session(host, cabinets));
        await host.parameter('Cab').set(cab);
        await host.parameter('Double').set(double);
        await first(host, 4800);
        if (!cabinets.irLinked) await show(plugin, 'R');
        const whole = `${cabinets.irLinked ? 'Both cabinets' : 'Right cabinet'}: ${what === 'built-in' ? 'Built-in cabinet' : name}`;
        await expect(plugin.getByRole('text', { name: whole, exact: true })).toBeVisible();
        expect(await plugin.getByRole('adjustable', { name: 'IR level', exact: true }).count(), why).toBe(what === 'built-in' ? 0 : 1);
        const { whole: box, nodes, under } = await strip();
        expect(box.height, why).toBeLessThanOrEqual(66);
        const controls = nodes.filter(({ accessibility }) =>
          ['button', 'togglebutton', 'adjustable', 'radiogroup'].includes(String(accessibility?.['role'])));
        const texts = nodes.filter(node => node.type === 'Text' && node.text
          && !['button', 'togglebutton', 'radiogroup'].some(role => under(node, role)) && node.visible);
        const all = [...controls, ...texts, ...nodes.filter(node => node.type === 'Image' && node.parent === texts[0]!.parent)];
        for (const node of all) {
          expect(inside(node.bounds!, box), `${why}: ${node.text ?? node.accessibility?.['name']}`).toBe(true);
          for (const other_ of all) {
            if (node !== other_) expect(apart(node.bounds!, other_.bounds!), `${why}: ${JSON.stringify([node, other_])}`).toBe(true);
          }
        }
        // Each label in its button.
        for (const role of ['button', 'radio']) for (const label of nodes.filter(node => node.type === 'Text' && under(node, role))) {
          expect(inside(label.bounds!, under(label, role)!.bounds!), `${why}: ${label.text}`).toBe(true);
        }
        // A name is there whole, or shows that it goes on.
        const text = nodes.find(node => node.accessibility?.['name'] === whole)!.text!;
        if (what !== 'built-in') {
          expect(text, why).toMatch(kind === 'short' || kind === 'ordinary' ? new RegExp(`^${name}$`) : /^.{4,}….{4,}$/);
          expect(name.startsWith(text.split('…')[0]!) && name.endsWith(text.split('…').at(-1)!), why).toBe(true);
        }
      }
    }
  }
}, 180_000);
