import { launchHost, rms, sine } from '@soundor/vitest-e2e';
import { expect, test } from 'vitest';

const tone = () => sine(146.83, { seconds: 0.5, amplitude: 0.18 });

test('a mono DI feeds two identical outputs until Double is engaged', async () => {
  const host = await launchHost();
  const input = tone();
  const run = async () => (await host.process({ inputs: [[input]] })).outputs[0]!;
  const [left, right] = await run();
  expect(rms(left!)).toBeGreaterThan(0.01);
  expect(left!).toBeCloseToAudio(right!);
  await host.parameter('Double').set(1);
  const [a,b] = await run();
  expect(rms(a!.map((v, i) => v - b![i]!))).toBeGreaterThan(0.01);
});

test('the output trim applies decibels and bypass restores the DI', async () => {
  const host = await launchHost();
  const input = tone();
  const run = async () => (await host.process({ inputs: [[input]] })).outputs[0]![0]!;
  const plain = await run();
  await host.parameter('Output').set({ plain: -12 });
  await host.reset();
  await host.process({ frames: 8192 });
  const quiet = await run();
  expect(20 * Math.log10(rms(quiet) / rms(plain))).toBeCloseTo(-12, 1);
  await host.parameter('Bypass').set(1);
  await host.process({ frames: 8192 });
  expect(await run()).toBeCloseToAudio(input);
});

test('Cab off keeps distortion and passes the upper harmonics to an external IR', async () => {
  const host = await launchHost();
  const high = sine(8000, { seconds: 0.25, amplitude: 0.08 });
  const play = async () => (await host.process({ inputs: [[high]] })).outputs[0]![0]!.slice(6000);
  const speaker = await play();
  await host.parameter('Cab').set(0);
  const direct = await play();
  expect(rms(direct)).toBeGreaterThan(0.025);
  expect(rms(direct)).toBeGreaterThan(4 * rms(speaker));
  expect(rms(direct.map((x, i) => x - high[6000 + i]!))).toBeGreaterThan(0.01);
});

test('the graphic EQ sliders shape the sound only while the EQ is in', async () => {
  const host = await launchHost();
  const input = tone();
  const run = async () => {
    await host.reset();
    await host.process({ frames: 8192 });
    return (await host.process({ inputs: [[input]] })).outputs[0]![0]!;
  };
  const change = (a: Float32Array, b: Float32Array) => rms(a.map((v, i) => v - b[i]!)) / rms(a);
  const flat = async () => host.parameter('EQ 240').set({ plain: 0 });
  const boost = async () => host.parameter('EQ 240').set({ plain: 10 });

  await host.parameter('EQ').set(0.5); // Out
  await flat();
  const outFlat = await run();
  await boost();
  expect(await run()).toBeCloseToAudio(outFlat);

  await host.parameter('EQ').set(0); // In
  await flat();
  const inFlat = await run();
  await boost();
  const inBoosted = await run();
  // Measured 0.50: the boost reshapes the tone by half its level.
  expect(change(inFlat, inBoosted)).toBeGreaterThan(0.1);
});

test('sessions recall amp settings, Gate, Cab and Double', async () => {
  for (const gate of [-25, -90]) {
    const first = await launchHost();
    await first.parameter('Lead Drive').set({ plain: 6.5 });
    await first.parameter('EQ 750').set({ plain: 3 });
    await first.parameter('Lead').set(0);
    await first.parameter('EQ').set(1);
    await first.parameter('Oversampling').set(1);
    await first.parameter('Double').set(1);
    await first.parameter('Cab').set(0);
    await first.parameter('Gate').set({ plain: gate });
    await first.parameter('Input Boost').set(1);
    await first.parameter('Boost Type').set(0.5); // Super OD
    await first.parameter('Boost Level').set({ plain: 19.7 });
    const state = await first.getState();

    const second = await launchHost();
    // Move Gate and boost away from both defaults and saved values before restoring.
    await second.parameter('Gate').set({ plain: -20 });
    await second.parameter('Boost Type').set(0.25);
    await second.parameter('Boost Level').set({ plain: 3 });
    expect((await second.parameter('Gate').get()).plain).toBeCloseTo(-20);
    await second.setState(state);
    expect((await second.parameter('Lead Drive').get()).plain).toBeCloseTo(6.5);
    expect((await second.parameter('EQ 750').get()).plain).toBeCloseTo(3);
    expect((await second.parameter('Lead').get()).normalized).toBe(0);
    expect((await second.parameter('EQ').get()).normalized).toBe(1);
    expect((await second.parameter('Oversampling').get()).normalized).toBe(1);
    expect((await second.parameter('Double').get()).plain).toBe(1);
    expect((await second.parameter('Cab').get()).plain).toBe(0);
    expect((await second.parameter('Gate').get()).plain).toBeCloseTo(gate);
    expect((await second.parameter('Gate').get()).display).toBe(gate === -90 ? 'Off' : '-25.0 dB');
    await expect(second.parameter('Input Boost')).toHaveNormalizedValue(1);
    await expect(second.parameter('Boost Type')).toHaveNormalizedValue(0.5);
    expect((await second.parameter('Boost Level').get()).plain).toBeCloseTo(19.7);
  }
});
