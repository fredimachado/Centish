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

test('sessions recall amp settings and Double', async () => {
  const first = await launchHost();
  await first.parameter('Gain').set({ plain: 6.5 });
  await first.parameter('Double').set(1);
  const state = await first.getState();
  const second = await launchHost();
  await second.setState(state);
  expect((await second.parameter('Gain').get()).plain).toBeCloseTo(6.5);
  expect((await second.parameter('Double').get()).plain).toBe(1);
});
