import { readSnapshot } from '@soundor/core/state';
import type { PluginState, Vst3Host } from '@soundor/vst3-host';
import { launchHost, launchPlugin, rms, sine } from '@soundor/vitest-e2e';
import { expect, test } from 'vitest';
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
}

/** The host's own saved state, with these responses in it. */
async function session(host: Vst3Host, state: Cabinets) {
  const saved = await host.getState();
  const document = JSON.parse(Buffer.from(saved.component).toString('utf8'));
  Object.assign(document.state, state);
  return { component: Buffer.from(JSON.stringify(document)), controller: saved.controller };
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
  const changed = [...long];
  changed[500]! ^= 1;
  // The first has the id of the one that plays, the others the id their samples give.
  for (const [why, irLeft] of Object.entries({
    changed: changed.map(word => word >>> 0),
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
  const fromTheStart = async (state: PluginState) => {
    await host.recreate();
    await host.setState(state);
    await host.configure({ sampleRate: rate, blockSize: 512, processMode: 'offline' });
    return first(host);
  };
  const [y, wanted, plain] = [await fromTheStart(trimmed), await fromTheStart(same), await fromTheStart(recorded)];
  for (const side of [0, 1]) {
    expect(off(y[side]!, wanted[side]!)).toBeLessThan(1e-4);
    expect(off(plain[side]!, wanted[side]!)).toBeGreaterThan(0.1);
  }
  // Out of range: a level nobody could have set.
  for (const trim of [-361, 121, 3000])
    expect(await fromTheStart(await session(host, { ...both, irLeftTrim: trim, irRightTrim: trim }))).toEqual(plain);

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

test('sessions from before responses open with the built-in cabinet and save again', async () => {
  const host = await launchHost();
  await host.setState(sessionSchema3B());
  const none = { irLeft: [], irRight: [], irLeftTrim: 0, irRightTrim: 0, irLinked: true };
  expect(parse(await host.getState()).state).toMatchObject(none);
  // As 0.11.0 saved them, of the schema before responses.
  const saved = (schema: number, dropped: string[], state: PluginState) => {
    const document = JSON.parse(Buffer.from(state.component).toString('utf8'));
    document.schema = schema;
    for (const field of dropped) delete document.state[field];
    const component = new TextEncoder().encode(JSON.stringify(document));
    return { ...state, component };
  };
  await host.recreate();
  await host.parameter('Volume').set(0.25);
  const old = saved(4, Object.keys(none), await host.getState());
  expect(Object.keys(parse(old).state).toSorted()).toEqual(['compareOther', 'compareSide']);
  await host.recreate();
  const plain = await play(host, await host.getState());
  const heard = await play(host, old);
  expect(off(heard[0]!, plain[0]!)).toBeGreaterThan(0.01);
  const again = await host.getState();
  expect(parse(again).state).toMatchObject(none);
  expect(parse(again).parameters).toEqual(parse(old).parameters);

  // And as the first builds with responses did, without trims.
  const loaded = { irLeft: long, irRight: other, irLinked: false };
  const recorded = await session(host, loaded);
  const before = saved(5, ['irLeftTrim', 'irRightTrim'], recorded);
  expect(parse(before).state).not.toHaveProperty('irLeftTrim');
  expect(await play(host, before)).toEqual(await play(host, recorded));
  expect(parse(await host.getState()).state).toMatchObject({ ...none, ...loaded });
});

test('two responses of the longest kind fit the session', async () => {
  const largest = pack('n'.repeat(120), response(38400, 3), 192000);
  expect(largest.length).toBe(38434);
  const host = await launchHost();
  await host.setState(await session(host, { irLeft: largest, irRight: largest.slice(), irLinked: false }));
  const saved = await host.getState();
  expect(parse(saved).state).toMatchObject({ irLeft: largest, irRight: largest });
  await host.recreate();
  await host.setState(saved);
  expect(rms((await first(host))[0]!)).toBeGreaterThan(0.001);
});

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

  await button('Unlink cabinets').click();
  await button('Cabinet side: left').click();
  // The right side starts as the left's copy.
  await expect(plugin.getByText('Long', { exact: true })).toBeVisible();
  await button('Use built-in cabinet').click();
  expect(await play()).toEqual(loaded);

  await plugin.getByRole('radio', { name: 'B', exact: true }).click();
  await button('Next preset').click();
  const document = parse(await plugin.host.getState());
  expect(document.state).toMatchObject({ irLeft: long, irRight: [], irLinked: false });
}, 30_000);
