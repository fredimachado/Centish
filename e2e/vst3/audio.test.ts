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
  for (const [gate, lowCut, highCut] of [[-25, 250, 6000], [-90, 20, 20000]] as const) {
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
    await first.parameter('Input Boost R').set(1);
    await first.parameter('Boost Type').set(0.5); // Super OD
    await first.parameter('Boost Type R').set(0.5);
    await first.parameter('Boost Level').set({ plain: 19.7 });
    await first.parameter('Boost Level R').set({ plain: 19.7 });
    await first.parameter('Input EQ').set(1);
    await first.parameter('Input EQ R').set(1);
    await first.parameter('EQ Type').set(0.5); // Low Shelf
    await first.parameter('EQ Type R').set(0.5);
    await first.parameter('EQ Frequency').set({ plain: 800 });
    await first.parameter('EQ Frequency R').set({ plain: 800 });
    await first.parameter('EQ Q').set({ plain: 2.2 });
    await first.parameter('EQ Q R').set({ plain: 2.2 });
    await first.parameter('EQ Gain').set({ plain: 5.5 });
    await first.parameter('EQ Gain R').set({ plain: 5.5 });
    await first.parameter('Low Cut').set({ plain: lowCut });
    await first.parameter('Low Cut R').set({ plain: lowCut });
    await first.parameter('High Cut').set({ plain: highCut });
    await first.parameter('High Cut R').set({ plain: highCut });
    await first.parameter('Definition').set({ plain: -3.5 });
    await first.parameter('Definition R').set({ plain: -3.5 });
    const state = await first.getState();

    const second = await launchHost();
    // Move Gate, boost and EQ away from both defaults and saved values before restoring.
    await second.parameter('Gate').set({ plain: -20 });
    await second.parameter('Boost Type').set(0.25);
    await second.parameter('Boost Type R').set(0.25);
    await second.parameter('Boost Level').set({ plain: 3 });
    await second.parameter('Boost Level R').set({ plain: 3 });
    await second.parameter('Input EQ').set(0);
    await second.parameter('Input EQ R').set(0);
    await second.parameter('EQ Type').set(1);
    await second.parameter('EQ Type R').set(1);
    await second.parameter('EQ Frequency').set({ plain: 3000 });
    await second.parameter('EQ Frequency R').set({ plain: 3000 });
    await second.parameter('EQ Q').set({ plain: 0.4 });
    await second.parameter('EQ Q R').set({ plain: 0.4 });
    await second.parameter('EQ Gain').set({ plain: -8 });
    await second.parameter('EQ Gain R').set({ plain: -8 });
    await second.parameter('Low Cut').set({ plain: 500 });
    await second.parameter('Low Cut R').set({ plain: 500 });
    await second.parameter('High Cut').set({ plain: 2500 });
    await second.parameter('High Cut R').set({ plain: 2500 });
    await second.parameter('Definition').set({ plain: 7.5 });
    await second.parameter('Definition R').set({ plain: 7.5 });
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
    await expect(second.parameter('Input EQ')).toHaveNormalizedValue(1);
    await expect(second.parameter('EQ Type')).toHaveNormalizedValue(0.5);
    expect((await second.parameter('EQ Frequency').get()).plain).toBeCloseTo(800, 0);
    expect((await second.parameter('EQ Q').get()).plain).toBeCloseTo(2.2, 2);
    expect((await second.parameter('EQ Q').get()).display).toBe('2.200');
    expect((await second.parameter('EQ Gain').get()).plain).toBeCloseTo(5.5, 1);
    expect((await second.parameter('Low Cut').get()).plain).toBeCloseTo(lowCut, 0);
    expect((await second.parameter('Low Cut').get()).display).toBe(lowCut === 20 ? 'Off' : '250.0 Hz');
    expect((await second.parameter('High Cut').get()).plain).toBeCloseTo(highCut, 0);
    expect((await second.parameter('High Cut').get()).display).toBe(highCut === 20000 ? 'Off' : '6000.0 Hz');
    expect((await second.parameter('Definition').get()).plain).toBeCloseTo(-3.5, 1);
  }
});

test('the input boost drives both voices and leaves bypass dry', async () => {
  const host = await launchHost();
  const base = tone();
  // Mix bass and upper harmonics so all five voicings separate cleanly.
  const high = sine(1800, { seconds: 0.5, amplitude: 0.06 });
  const input = base.map((v, i) => v + high[i]!);
  const run = async () => {
    await host.reset();
    await host.process({ frames: 8192 });
    return (await host.process({ inputs: [[input]] })).outputs[0]!;
  };
  const change = (a: Float32Array, b: Float32Array) => rms(a.map((v, i) => v - b[i]!)) / rms(a);

  await host.parameter('Double').set(1);
  await host.parameter('Input Boost').set(0);
  await host.parameter('Input Boost R').set(0);
  await host.parameter('Boost Type').set(0);
  await host.parameter('Boost Type R').set(0);
  await host.parameter('Boost Level').set({ plain: 0 });
  await host.parameter('Boost Level R').set({ plain: 0 });
  const offDefault = await run();
  expect(rms(offDefault[0]!)).toBeGreaterThan(0.01);
  expect(rms(offDefault[1]!)).toBeGreaterThan(0.01);

  // Changing Type and Level while off leaves both channels untouched.
  await host.parameter('Boost Type').set(1); // Treble Boost
  await host.parameter('Boost Type R').set(1);
  await host.parameter('Boost Level').set({ plain: 24 });
  await host.parameter('Boost Level R').set({ plain: 24 });
  const offExtreme = await run();
  expect(offExtreme[0]!).toBeCloseToAudio(offDefault[0]!);
  expect(offExtreme[1]!).toBeCloseToAudio(offDefault[1]!);

  // Neutral at 0 dB matches Off; raising Level changes the distorted output.
  await host.parameter('Input Boost').set(1);
  await host.parameter('Input Boost R').set(1);
  await host.parameter('Boost Type').set(0); // Neutral
  await host.parameter('Boost Type R').set(0);
  await host.parameter('Boost Level').set({ plain: 0 });
  await host.parameter('Boost Level R').set({ plain: 0 });
  const neutral0 = await run();
  expect(neutral0[0]!).toBeCloseToAudio(offDefault[0]!);
  expect(neutral0[1]!).toBeCloseToAudio(offDefault[1]!);

  await host.parameter('Boost Level').set({ plain: 12 });
  await host.parameter('Boost Level R').set({ plain: 12 });
  const neutral12 = await run();
  expect(change(neutral0[0]!, neutral12[0]!)).toBeGreaterThan(0.05);
  expect(change(neutral0[1]!, neutral12[1]!)).toBeGreaterThan(0.05);

  // Each shaped voicing differs from Neutral on both voices.
  for (const pos of [0.25, 0.5, 0.75, 1]) {
    await host.parameter('Boost Type').set(pos);
    await host.parameter('Boost Type R').set(pos);
    const shaped = await run();
    expect(change(neutral12[0]!, shaped[0]!)).toBeGreaterThan(0.02);
    expect(change(neutral12[1]!, shaped[1]!)).toBeGreaterThan(0.02);
  }

  // Bypass returns the DI dry even with boost maxed.
  await host.parameter('Boost Type').set(0.25); // T808
  await host.parameter('Boost Type R').set(0.25);
  await host.parameter('Boost Level').set({ plain: 24 });
  await host.parameter('Boost Level R').set({ plain: 24 });
  await host.parameter('Bypass').set(1);
  const dry = await run();
  expect(dry[0]!).toBeCloseToAudio(input);

  // Recreate and restore an enabled non-default boost session without an editor.
  await host.parameter('Bypass').set(0);
  await host.parameter('Boost Type').set(0.5); // Super OD
  await host.parameter('Boost Type R').set(0.5);
  await host.parameter('Boost Level').set({ plain: 15.5 });
  await host.parameter('Boost Level R').set({ plain: 15.5 });
  const before = await run();
  const state = await host.getState();

  await host.recreate();
  const recreated = await run();
  expect(change(before[0]!, recreated[0]!)).toBeGreaterThan(0.1);
  await host.setState(state);
  const after = await run();
  expect(change(before[0]!, after[0]!)).toBeLessThan(1e-3);
  expect(change(before[1]!, after[1]!)).toBeLessThan(1e-3);
});

test('a host restart during a boost move starts at the current settings', async () => {
  const input = tone();
  for (const [name, from, to] of [
    ['Boost Type', 0, 0.25],
    ['Boost Level', 0, 1],
  ] as const) {
    const moving = await launchHost();
    await moving.parameter('Double').set(1);
    await moving.parameter('Input Boost').set(1);
    await moving.parameter('Input Boost R').set(1);
    await moving.parameter(name).set(from);
    await moving.parameter(`${name} R`).set(from);
    await moving.process({ inputs: [[input.subarray(0, 4000)]] });
    await moving.parameter(name).set(to);
    await moving.parameter(`${name} R`).set(to);
    await moving.process({ inputs: [[input.subarray(4000, 4064)]] });
    await moving.reset();
    // Immediate render with no settling silence.
    const restarted = (await moving.process({ inputs: [[input]] })).outputs[0]!;

    const fresh = await launchHost();
    await fresh.parameter('Double').set(1);
    await fresh.parameter('Input Boost').set(1);
    await fresh.parameter('Input Boost R').set(1);
    await fresh.parameter(name).set(to);
    await fresh.parameter(`${name} R`).set(to);
    const expected = (await fresh.process({ inputs: [[input]] })).outputs[0]!;

    expect(rms(expected[0]!)).toBeGreaterThan(0.01);
    expect(rms(expected[1]!)).toBeGreaterThan(0.01);
    expect(restarted[0]!).toBeCloseToAudio(expected[0]!);
    expect(restarted[1]!).toBeCloseToAudio(expected[1]!);
  }
});

test('the input EQ shapes both voices, passes dry when off or neutral, and restarts cleanly', async () => {
  const host = await launchHost();
  const low = sine(110, { seconds: 0.5, amplitude: 0.12 });
  const mid = sine(1000, { seconds: 0.5, amplitude: 0.08 });
  const high = sine(4500, { seconds: 0.5, amplitude: 0.06 });
  const input = low.map((v, i) => v + mid[i]! + high[i]!);
  const run = async () => {
    await host.reset();
    await host.process({ frames: 8192 });
    return (await host.process({ inputs: [[input]] })).outputs[0]!;
  };
  const change = (a: Float32Array, b: Float32Array) => rms(a.map((v, i) => v - b[i]!)) / rms(a);

  await host.parameter('Double').set(1);
  await host.parameter('Input EQ').set(0);
  await host.parameter('Input EQ R').set(0);
  const offDefault = await run();
  expect(rms(offDefault[0]!)).toBeGreaterThan(0.01);
  expect(rms(offDefault[1]!)).toBeGreaterThan(0.01);

  // Stored non-neutral EQ settings while Off leave both voices identical.
  await host.parameter('EQ Type').set(1); // High Shelf
  await host.parameter('EQ Type R').set(1);
  await host.parameter('EQ Frequency').set({ plain: 600 });
  await host.parameter('EQ Frequency R').set({ plain: 600 });
  await host.parameter('EQ Q').set({ plain: 3.5 });
  await host.parameter('EQ Q R').set({ plain: 3.5 });
  await host.parameter('EQ Gain').set({ plain: 12 });
  await host.parameter('EQ Gain R').set({ plain: 12 });
  await host.parameter('Low Cut').set({ plain: 500 });
  await host.parameter('Low Cut R').set({ plain: 500 });
  await host.parameter('High Cut').set({ plain: 2000 });
  await host.parameter('High Cut R').set({ plain: 2000 });
  await host.parameter('Definition').set({ plain: -10 });
  await host.parameter('Definition R').set({ plain: -10 });
  const offExtreme = await run();
  expect(offExtreme[0]!).toBeCloseToAudio(offDefault[0]!);
  expect(offExtreme[1]!).toBeCloseToAudio(offDefault[1]!);

  // Enabled with all sections neutral also matches Off.
  await host.parameter('Input EQ').set(1);
  await host.parameter('Input EQ R').set(1);
  await host.parameter('EQ Gain').set({ plain: 0 });
  await host.parameter('EQ Gain R').set({ plain: 0 });
  await host.parameter('Low Cut').set({ plain: 20 });
  await host.parameter('Low Cut R').set({ plain: 20 });
  await host.parameter('High Cut').set({ plain: 20000 });
  await host.parameter('High Cut R').set({ plain: 20000 });
  await host.parameter('Definition').set({ plain: 0 });
  await host.parameter('Definition R').set({ plain: 0 });
  const neutralOn = await run();
  expect(neutralOn[0]!).toBeCloseToAudio(offDefault[0]!);
  expect(neutralOn[1]!).toBeCloseToAudio(offDefault[1]!);

  // Active band, cuts and Definition each clearly reshape both voices.
  await host.parameter('EQ Type').set(0); // Peaking
  await host.parameter('EQ Type R').set(0);
  await host.parameter('EQ Frequency').set({ plain: 1000 });
  await host.parameter('EQ Frequency R').set({ plain: 1000 });
  await host.parameter('EQ Q').set({ plain: 1.5 });
  await host.parameter('EQ Q R').set({ plain: 1.5 });
  await host.parameter('EQ Gain').set({ plain: 12 });
  await host.parameter('EQ Gain R').set({ plain: 12 });
  const boosted = await run();
  expect(change(offDefault[0]!, boosted[0]!)).toBeGreaterThan(0.05);
  expect(change(offDefault[1]!, boosted[1]!)).toBeGreaterThan(0.05);

  await host.parameter('EQ Gain').set({ plain: 0 });
  await host.parameter('EQ Gain R').set({ plain: 0 });
  await host.parameter('Low Cut').set({ plain: 500 });
  await host.parameter('Low Cut R').set({ plain: 500 });
  const cutLow = await run();
  expect(change(offDefault[0]!, cutLow[0]!)).toBeGreaterThan(0.05);

  await host.parameter('Low Cut').set({ plain: 20 });
  await host.parameter('Low Cut R').set({ plain: 20 });
  await host.parameter('High Cut').set({ plain: 1500 });
  await host.parameter('High Cut R').set({ plain: 1500 });
  const cutHigh = await run();
  expect(change(offDefault[0]!, cutHigh[0]!)).toBeGreaterThan(0.02);

  await host.parameter('High Cut').set({ plain: 20000 });
  await host.parameter('High Cut R').set({ plain: 20000 });
  await host.parameter('Definition').set({ plain: 10 });
  await host.parameter('Definition R').set({ plain: 10 });
  const tilted = await run();
  expect(change(offDefault[0]!, tilted[0]!)).toBeGreaterThan(0.05);

  // Host restart mid-fade starts immediately at the current EQ settings.
  const moving = await launchHost();
  await moving.parameter('Double').set(1);
  await moving.parameter('Input EQ').set(1);
  await moving.parameter('Input EQ R').set(1);
  await moving.parameter('EQ Type').set(0);
  await moving.parameter('EQ Type R').set(0);
  await moving.parameter('EQ Frequency').set({ plain: 800 });
  await moving.parameter('EQ Frequency R').set({ plain: 800 });
  await moving.parameter('EQ Gain').set({ plain: 10 });
  await moving.parameter('EQ Gain R').set({ plain: 10 });
  await moving.process({ inputs: [[input.subarray(0, 4000)]] });
  await moving.parameter('EQ Type').set(0.5); // Low Shelf
  await moving.parameter('EQ Type R').set(0.5);
  await moving.parameter('Input EQ').set(0);
  await moving.parameter('Input EQ R').set(0);
  await moving.process({ inputs: [[input.subarray(4000, 4064)]] });
  await moving.reset();
  const restarted = (await moving.process({ inputs: [[input]] })).outputs[0]!;

  const fresh = await launchHost();
  await fresh.parameter('Double').set(1);
  await fresh.parameter('Input EQ').set(0);
  await fresh.parameter('Input EQ R').set(0);
  await fresh.parameter('EQ Type').set(0.5);
  await fresh.parameter('EQ Type R').set(0.5);
  await fresh.parameter('EQ Frequency').set({ plain: 800 });
  await fresh.parameter('EQ Frequency R').set({ plain: 800 });
  await fresh.parameter('EQ Gain').set({ plain: 10 });
  await fresh.parameter('EQ Gain R').set({ plain: 10 });
  const expected = (await fresh.process({ inputs: [[input]] })).outputs[0]!;
  expect(restarted[0]!).toBeCloseToAudio(expected[0]!);
  expect(restarted[1]!).toBeCloseToAudio(expected[1]!);
});

test('host automation routes both boost sets independently', async () => {
  const base = tone();
  const high = sine(1800, { seconds: 0.5, amplitude: 0.06 });
  const input = base.map((v, i) => v + high[i]!);
  const change = (a: Float32Array, b: Float32Array) => rms(a.map((v, i) => v - b[i]!)) / rms(a);

  const host = await launchHost();
  const params = await host.getParameters();
  const idOf = (title: string) => {
    const found = params.find((entry) => entry.title === title);
    expect(found, `missing host parameter ${title}`).toBeDefined();
    return found!.id;
  };
  const ids = {
    double: idOf('Double'),
    lOn: idOf('Input Boost'),
    lType: idOf('Boost Type'),
    lLevel: idOf('Boost Level'),
    rOn: idOf('Input Boost R'),
    rType: idOf('Boost Type R'),
    rLevel: idOf('Boost Level R'),
  };
  expect(new Set(Object.values(ids)).size).toBe(7);

  // Set Double On and Left = T808 12 dB (0.5), Right = Treble Boost 18 dB (0.75) via real host IDs.
  const asymChanges = [
    { id: ids.double, value: 1, frameOffset: 0 },
    { id: ids.lOn, value: 1, frameOffset: 0 },
    { id: ids.lType, value: 0.25, frameOffset: 0 }, // T808
    { id: ids.lLevel, value: 0.5, frameOffset: 0 }, // 12 dB
    { id: ids.rOn, value: 1, frameOffset: 0 },
    { id: ids.rType, value: 1, frameOffset: 0 }, // Treble Boost
    { id: ids.rLevel, value: 0.75, frameOffset: 0 }, // 18 dB
  ];
  await host.reset();
  const asym = (await host.process({ inputs: [[input]], parameterChanges: asymChanges })).outputs[0]!;

  // Matched symmetric references for Left (T808 12 dB) and Right (Treble Boost 18 dB).
  const renderSymmetric = async (on: number, type: number, level: number) => {
    const refHost = await launchHost();
    const refParams = await refHost.getParameters();
    const refId = (title: string) => refParams.find((entry) => entry.title === title)!.id;
    const changes = [
      { id: refId('Double'), value: 1, frameOffset: 0 },
      { id: refId('Input Boost'), value: on, frameOffset: 0 },
      { id: refId('Boost Type'), value: type, frameOffset: 0 },
      { id: refId('Boost Level'), value: level, frameOffset: 0 },
      { id: refId('Input Boost R'), value: on, frameOffset: 0 },
      { id: refId('Boost Type R'), value: type, frameOffset: 0 },
      { id: refId('Boost Level R'), value: level, frameOffset: 0 },
    ];
    await refHost.reset();
    return (await refHost.process({ inputs: [[input]], parameterChanges: changes })).outputs[0]!;
  };

  const refLeft = await renderSymmetric(1, 0.25, 0.5);
  const refRight = await renderSymmetric(1, 1, 0.75);
  expect(change(refLeft[1]!, refRight[1]!)).toBeGreaterThan(0.05);
  expect(asym[0]!).toBeCloseToAudio(refLeft[0]!);
  expect(asym[1]!).toBeCloseToAudio(refRight[1]!);

  // Automate ONLY Right off while keeping Left at T808 12 dB: Left stays identical, Right matches Off.
  const rightOffChanges = [
    { id: ids.rOn, value: 0, frameOffset: 0 },
    { id: ids.rType, value: 0, frameOffset: 0 },
    { id: ids.rLevel, value: 0, frameOffset: 0 },
  ];
  await host.reset();
  const afterRightOff = (
    await host.process({ inputs: [[input]], parameterChanges: rightOffChanges })
  ).outputs[0]!;
  const refOff = await renderSymmetric(0, 0, 0);
  expect(afterRightOff[0]!).toBeCloseToAudio(refLeft[0]!);
  expect(afterRightOff[1]!).toBeCloseToAudio(refOff[1]!);
  expect(change(afterRightOff[1]!, refRight[1]!)).toBeGreaterThan(0.05);
});

test('host automation routes both EQ sets independently', async () => {
  const low = sine(110, { seconds: 0.5, amplitude: 0.12 });
  const mid = sine(1000, { seconds: 0.5, amplitude: 0.08 });
  const high = sine(4500, { seconds: 0.5, amplitude: 0.06 });
  const input = low.map((v, i) => v + mid[i]! + high[i]!);
  const change = (a: Float32Array, b: Float32Array) => rms(a.map((v, i) => v - b[i]!)) / rms(a);

  const host = await launchHost();
  const params = await host.getParameters();
  const idOf = (title: string) => {
    const found = params.find((entry) => entry.title === title);
    expect(found, `missing host parameter ${title}`).toBeDefined();
    return found!.id;
  };
  const ids = {
    double: idOf('Double'),
    lOn: idOf('Input EQ'),
    lType: idOf('EQ Type'),
    lFreq: idOf('EQ Frequency'),
    lQ: idOf('EQ Q'),
    lGain: idOf('EQ Gain'),
    lLow: idOf('Low Cut'),
    lHigh: idOf('High Cut'),
    lDef: idOf('Definition'),
    rOn: idOf('Input EQ R'),
    rType: idOf('EQ Type R'),
    rFreq: idOf('EQ Frequency R'),
    rQ: idOf('EQ Q R'),
    rGain: idOf('EQ Gain R'),
    rLow: idOf('Low Cut R'),
    rHigh: idOf('High Cut R'),
    rDef: idOf('Definition R'),
  };
  expect(new Set(Object.values(ids)).size).toBe(17);

  type EqNorm = {
    on: number;
    type: number;
    freq: number;
    q: number;
    gain: number;
    low: number;
    high: number;
    def: number;
  };
  const leftCfg: EqNorm = {
    on: 1,
    type: 0.5, // Low Shelf
    freq: 0.45,
    q: 0.4,
    gain: 0.9, // strong boost
    low: 0.35,
    high: 0.85,
    def: 0.8,
  };
  const rightCfg: EqNorm = {
    on: 1,
    type: 1.0, // High Shelf
    freq: 0.72,
    q: 0.75,
    gain: 0.1, // strong cut
    low: 0.1,
    high: 0.55,
    def: 0.15,
  };
  const rightAlt: EqNorm = {
    on: 0,
    type: 0,
    freq: 0.5,
    q: 0.5,
    gain: 0.5,
    low: 0,
    high: 1,
    def: 0.5,
  };

  const renderSymmetric = async (cfg: EqNorm) => {
    const refHost = await launchHost();
    const refParams = await refHost.getParameters();
    const refId = (title: string) => refParams.find((entry) => entry.title === title)!.id;
    const changes = [
      { id: refId('Double'), value: 1, frameOffset: 0 },
      { id: refId('Input EQ'), value: cfg.on, frameOffset: 0 },
      { id: refId('EQ Type'), value: cfg.type, frameOffset: 0 },
      { id: refId('EQ Frequency'), value: cfg.freq, frameOffset: 0 },
      { id: refId('EQ Q'), value: cfg.q, frameOffset: 0 },
      { id: refId('EQ Gain'), value: cfg.gain, frameOffset: 0 },
      { id: refId('Low Cut'), value: cfg.low, frameOffset: 0 },
      { id: refId('High Cut'), value: cfg.high, frameOffset: 0 },
      { id: refId('Definition'), value: cfg.def, frameOffset: 0 },
      { id: refId('Input EQ R'), value: cfg.on, frameOffset: 0 },
      { id: refId('EQ Type R'), value: cfg.type, frameOffset: 0 },
      { id: refId('EQ Frequency R'), value: cfg.freq, frameOffset: 0 },
      { id: refId('EQ Q R'), value: cfg.q, frameOffset: 0 },
      { id: refId('EQ Gain R'), value: cfg.gain, frameOffset: 0 },
      { id: refId('Low Cut R'), value: cfg.low, frameOffset: 0 },
      { id: refId('High Cut R'), value: cfg.high, frameOffset: 0 },
      { id: refId('Definition R'), value: cfg.def, frameOffset: 0 },
    ];
    await refHost.reset();
    return (await refHost.process({ inputs: [[input]], parameterChanges: changes })).outputs[0]!;
  };

  await host.reset();
  const asym = (
    await host.process({
      inputs: [[input]],
      parameterChanges: [
        { id: ids.double, value: 1, frameOffset: 0 },
        { id: ids.lOn, value: leftCfg.on, frameOffset: 0 },
        { id: ids.lType, value: leftCfg.type, frameOffset: 0 },
        { id: ids.lFreq, value: leftCfg.freq, frameOffset: 0 },
        { id: ids.lQ, value: leftCfg.q, frameOffset: 0 },
        { id: ids.lGain, value: leftCfg.gain, frameOffset: 0 },
        { id: ids.lLow, value: leftCfg.low, frameOffset: 0 },
        { id: ids.lHigh, value: leftCfg.high, frameOffset: 0 },
        { id: ids.lDef, value: leftCfg.def, frameOffset: 0 },
        { id: ids.rOn, value: rightCfg.on, frameOffset: 0 },
        { id: ids.rType, value: rightCfg.type, frameOffset: 0 },
        { id: ids.rFreq, value: rightCfg.freq, frameOffset: 0 },
        { id: ids.rQ, value: rightCfg.q, frameOffset: 0 },
        { id: ids.rGain, value: rightCfg.gain, frameOffset: 0 },
        { id: ids.rLow, value: rightCfg.low, frameOffset: 0 },
        { id: ids.rHigh, value: rightCfg.high, frameOffset: 0 },
        { id: ids.rDef, value: rightCfg.def, frameOffset: 0 },
      ],
    })
  ).outputs[0]!;

  const refLeft = await renderSymmetric(leftCfg);
  const refRight = await renderSymmetric(rightCfg);
  const refOff = await renderSymmetric(rightAlt);
  expect(change(refLeft[1]!, refRight[1]!)).toBeGreaterThan(0.05);
  expect(asym[0]!).toBeCloseToAudio(refLeft[0]!);
  expect(asym[1]!).toBeCloseToAudio(refRight[1]!);

  // Automate ONLY Right off via host ParamIDs: Left stays identical, Right matches Off.
  await host.reset();
  const afterRightOff = (
    await host.process({
      inputs: [[input]],
      parameterChanges: [
        { id: ids.rOn, value: rightAlt.on, frameOffset: 0 },
        { id: ids.rType, value: rightAlt.type, frameOffset: 0 },
        { id: ids.rFreq, value: rightAlt.freq, frameOffset: 0 },
        { id: ids.rQ, value: rightAlt.q, frameOffset: 0 },
        { id: ids.rGain, value: rightAlt.gain, frameOffset: 0 },
        { id: ids.rLow, value: rightAlt.low, frameOffset: 0 },
        { id: ids.rHigh, value: rightAlt.high, frameOffset: 0 },
        { id: ids.rDef, value: rightAlt.def, frameOffset: 0 },
      ],
    })
  ).outputs[0]!;
  expect(afterRightOff[0]!).toBeCloseToAudio(refLeft[0]!);
  expect(afterRightOff[1]!).toBeCloseToAudio(refOff[1]!);
  expect(change(afterRightOff[1]!, refRight[1]!)).toBeGreaterThan(0.05);
});
