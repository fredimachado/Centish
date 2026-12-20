import { testState } from '@soundor/testing-library';
import { parameters } from 'soundor:parameters';
import { state } from 'soundor:state';
import { expect, test } from 'vitest';

import { switchCompare } from '../compare';

function nextFloat32Up(x: number): number {
  const buf = new ArrayBuffer(4);
  const f32 = new Float32Array(buf);
  const u32 = new Uint32Array(buf);
  f32[0] = x;
  u32[0] = u32[0]! + 1;
  return f32[0]!;
}

function nextFloat32Down(x: number): number {
  const buf = new ArrayBuffer(4);
  const f32 = new Float32Array(buf);
  const u32 = new Uint32Array(buf);
  f32[0] = x;
  u32[0] = u32[0]! - 1;
  return f32[0]!;
}

test('input EQ declares its plain values, mappings and text', () => {
  expect(parameters.inEq.info).toEqual({
    id: 'inEq',
    label: 'Input EQ',
    access: 'automatable',
    type: 'boolean',
    default: false,
  });
  expect(parameters.inEqType.info).toEqual({
    id: 'inEqType',
    label: 'EQ Type',
    access: 'automatable',
    type: 'choice',
    default: 'peaking',
    options: [
      { value: 'peaking', label: 'Peaking' },
      { value: 'lowShelf', label: 'Low Shelf' },
      { value: 'highShelf', label: 'High Shelf' },
    ],
  });
  expect(parameters.inEqFreq.info).toEqual({
    id: 'inEqFreq',
    label: 'EQ Frequency',
    access: 'automatable',
    type: 'float32',
    unit: 'Hz',
    min: 20,
    max: 20000,
    default: 1000,
  });
  expect(parameters.inEqQ.info).toEqual({
    id: 'inEqQ',
    label: 'EQ Q',
    access: 'automatable',
    type: 'float32',
    min: 0.1,
    max: 4,
    default: Math.fround(0.707),
  });
  expect(parameters.inEqGain.info).toEqual({
    id: 'inEqGain',
    label: 'EQ Gain',
    access: 'automatable',
    type: 'float32',
    unit: 'dB',
    min: -12,
    max: 12,
    step: 0.1,
    default: 0,
  });
  expect(parameters.inLowCut.info).toEqual({
    id: 'inLowCut',
    label: 'Low Cut',
    access: 'automatable',
    type: 'float32',
    unit: 'Hz',
    min: 20,
    max: 1000,
    default: 20,
  });
  expect(parameters.inHighCut.info).toEqual({
    id: 'inHighCut',
    label: 'High Cut',
    access: 'automatable',
    type: 'float32',
    unit: 'Hz',
    min: 1000,
    max: 20000,
    default: 20000,
  });
  expect(parameters.definition.info).toEqual({
    id: 'definition',
    label: 'Definition',
    access: 'automatable',
    type: 'float32',
    min: -10,
    max: 10,
    step: 0.1,
    default: 0,
  });

  // Endpoints and logarithmic midpoints.
  expect(parameters.inEqFreq.toNormalized(20)).toBe(0);
  expect(parameters.inEqFreq.toNormalized(20000)).toBe(1);
  expect(parameters.inEqFreq.fromNormalized(0)).toBe(20);
  expect(parameters.inEqFreq.fromNormalized(1)).toBe(20000);
  expect(parameters.inEqFreq.fromNormalized(0.5)).toBeCloseTo(Math.sqrt(20 * 20000), 2);

  expect(parameters.inEqQ.toNormalized(0.1)).toBeCloseTo(0, 7);
  expect(parameters.inEqQ.toNormalized(4)).toBe(1);
  expect(parameters.inEqQ.fromNormalized(0)).toBe(Math.fround(0.1));
  expect(parameters.inEqQ.fromNormalized(1)).toBe(4);
  expect(parameters.inEqQ.fromNormalized(0.5)).toBeCloseTo(Math.sqrt(0.1 * 4), 5);
  expect(parameters.inEqQ.format(parameters.inEqQ.info.default)).toBe('0.707');
  expect(parameters.inEqQ.format(0.1)).toBe('0.100');
  expect(parameters.inEqQ.format(4)).toBe('4.000');

  expect(parameters.inEqGain.toNormalized(-12)).toBe(0);
  expect(parameters.inEqGain.toNormalized(0)).toBe(0.5);
  expect(parameters.inEqGain.toNormalized(12)).toBe(1);

  expect(parameters.inLowCut.toNormalized(20)).toBe(0);
  expect(parameters.inLowCut.toNormalized(1000)).toBe(1);
  expect(parameters.inLowCut.fromNormalized(0)).toBe(20);
  expect(parameters.inLowCut.fromNormalized(1)).toBe(1000);
  expect(parameters.inLowCut.fromNormalized(0.5)).toBeCloseTo(Math.sqrt(20 * 1000), 2);

  expect(parameters.inHighCut.toNormalized(1000)).toBe(0);
  expect(parameters.inHighCut.toNormalized(20000)).toBe(1);
  expect(parameters.inHighCut.fromNormalized(0)).toBe(1000);
  expect(parameters.inHighCut.fromNormalized(1)).toBe(20000);
  expect(parameters.inHighCut.fromNormalized(0.5)).toBeCloseTo(Math.sqrt(1000 * 20000), 1);

  expect(parameters.definition.toNormalized(-10)).toBe(0);
  expect(parameters.definition.toNormalized(0)).toBe(0.5);
  expect(parameters.definition.toNormalized(10)).toBe(1);
});

test('only the two cut endpoints are Off', () => {
  // Exact Off endpoints.
  expect(parameters.inLowCut.format(20)).toBe('Off');
  expect(parameters.inHighCut.format(20000)).toBe('Off');
  expect(parameters.inLowCut.format(1000)).toBe('1000.0 Hz');
  expect(parameters.inHighCut.format(1000)).toBe('1000.0 Hz');

  // Adjacent representable float32 active values never format as Off and round-trip active.
  const lowestActive = nextFloat32Up(20);
  expect(lowestActive).toBeGreaterThan(20);
  const lowNearText = parameters.inLowCut.format(lowestActive);
  expect(lowNearText).not.toBe('Off');
  expect(lowNearText).toMatch(/^20\.\d{6} Hz$/);
  const parsedLowNear = parameters.inLowCut.parse(lowNearText);
  expect(parsedLowNear).not.toBeNull();
  expect(parsedLowNear!).toBeGreaterThan(20);
  expect(parsedLowNear!).toBe(lowestActive);

  const highestActive = nextFloat32Down(20000);
  expect(highestActive).toBeLessThan(20000);
  const highNearText = parameters.inHighCut.format(highestActive);
  expect(highNearText).not.toBe('Off');
  expect(highNearText).toMatch(/^19999\.\d{3} Hz$/);
  const parsedHighNear = parameters.inHighCut.parse(highNearText);
  expect(parsedHighNear).not.toBeNull();
  expect(parsedHighNear!).toBeLessThan(20000);
  expect(parsedHighNear!).toBe(highestActive);

  // Near-endpoint transition at 0.1 Hz boundary.
  expect(parameters.inLowCut.format(Math.fround(20.05))).toMatch(/^20\.0\d{5} Hz$/);
  expect(parameters.inLowCut.format(Math.fround(20.1))).toBe('20.1 Hz');
  expect(parameters.inHighCut.format(Math.fround(19999.95))).toMatch(/^19999\.9\d{2} Hz$/);
  expect(parameters.inHighCut.format(Math.fround(19999.9))).toBe('19999.9 Hz');

  // Parsing Off (padded, mixed case) and numeric text with optional Hz.
  for (const offText of ['off', 'Off', ' OFF ', '\tOfF\t']) {
    expect(parameters.inLowCut.parse(offText), offText).toBe(20);
    expect(parameters.inHighCut.parse(offText), offText).toBe(20000);
  }
  expect(parameters.inLowCut.parse('150')).toBe(150);
  expect(parameters.inLowCut.parse('150 Hz')).toBe(150);
  expect(parameters.inLowCut.parse(' 303.8 HZ ')).toBeCloseTo(303.8, 3);
  expect(parameters.inHighCut.parse('5000')).toBe(5000);
  expect(parameters.inHighCut.parse('5000 hz')).toBe(5000);
  expect(parameters.inHighCut.parse(' 12500.5 HZ ')).toBeCloseTo(12500.5, 2);

  // Reject invalid text, wrong units, malformed/non-finite numbers and out-of-range values.
  parameters.inLowCut.set(300);
  parameters.inHighCut.set(5000);
  for (const invalid of [
    '', '   ', 'Off Hz', '150 dB', '150 hzx', '150 Hz Hz', 'abc', 'NaN', 'Infinity', '-Infinity',
  ]) {
    expect(parameters.inLowCut.parse(invalid), `low ${JSON.stringify(invalid)}`).toBeNull();
    expect(parameters.inHighCut.parse(invalid), `high ${JSON.stringify(invalid)}`).toBeNull();
  }
  for (const outOfRange of ['19.9', '0', '-10', '1000.1', '2000']) {
    expect(parameters.inLowCut.parse(outOfRange), `low ${outOfRange}`).toBeNull();
  }
  for (const outOfRange of ['999.9', '20', '-10', '20000.1', '30000']) {
    expect(parameters.inHighCut.parse(outOfRange), `high ${outOfRange}`).toBeNull();
  }
  expect(parameters.inLowCut.get()).toBe(300);
  expect(parameters.inHighCut.get()).toBe(5000);

  // Unrelated EQ controls never accept Off.
  for (const offText of ['off', 'Off', ' OFF ']) {
    expect(parameters.inEqFreq.parse(offText), `freq ${offText}`).toBeNull();
    expect(parameters.inEqQ.parse(offText), `q ${offText}`).toBeNull();
    expect(parameters.inEqGain.parse(offText), `gain ${offText}`).toBeNull();
    expect(parameters.definition.parse(offText), `def ${offText}`).toBeNull();
  }
});

test('invalid input EQ state follows Soundor recovery rules', () => {
  parameters.inEq.set(true);
  parameters.inEqType.set('highShelf');
  parameters.inEqFreq.set(800);
  parameters.inEqQ.set(2.5);
  parameters.inEqGain.set(6);
  parameters.inLowCut.set(300);
  parameters.inHighCut.set(5000);
  parameters.definition.set(4);

  // Missing top-level keys default cleanly.
  const missing = testState.restore({ version: 1, schema: 2, parameters: { volume: 4 }, state: {} });
  expect(missing.replaced.map(entry => entry.path)).toEqual(expect.arrayContaining([
    'parameters.inEq', 'parameters.inEqType', 'parameters.inEqFreq', 'parameters.inEqQ',
    'parameters.inEqGain', 'parameters.inLowCut', 'parameters.inHighCut', 'parameters.definition',
  ]));
  expect(parameters.inEq.get()).toBe(false);
  expect(parameters.inEqType.get()).toBe('peaking');
  expect(parameters.inEqFreq.get()).toBe(1000);
  expect(parameters.inEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.inEqGain.get()).toBe(0);
  expect(parameters.inLowCut.get()).toBe(20);
  expect(parameters.inHighCut.get()).toBe(20000);
  expect(parameters.definition.get()).toBe(0);

  // Mistyped, wrong choice/casing, wrong-case keys and unknown fields; valid neighbours stay.
  const invalid = testState.restore({
    version: 1,
    schema: 3,
    parameters: {
      volume: 6.5,
      inEq: 'yes',
      inEqType: 'Peaking',
      inEqFreq: null,
      inEqQ: '0.707',
      inEqGain: true,
      inLowCut: null,
      inHighCut: 'Off',
      definition: {},
      InEq: true,
      InEqFreq: 500,
      mysteryEq: 123,
    },
    state: {},
  });
  expect(invalid.ignored).toEqual(expect.arrayContaining([
    'parameters.InEq', 'parameters.InEqFreq', 'parameters.mysteryEq',
  ]));
  expect(invalid.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.inEq', reason: 'wrong type' },
    { path: 'parameters.inEqType', reason: 'unknown value' },
    { path: 'parameters.inEqFreq', reason: 'wrong type' },
    { path: 'parameters.inEqQ', reason: 'wrong type' },
    { path: 'parameters.inEqGain', reason: 'wrong type' },
    { path: 'parameters.inLowCut', reason: 'wrong type' },
    { path: 'parameters.inHighCut', reason: 'wrong type' },
    { path: 'parameters.definition', reason: 'wrong type' },
  ]));
  expect(parameters.volume.get()).toBe(6.5);
  expect(parameters.inEq.get()).toBe(false);
  expect(parameters.inEqType.get()).toBe('peaking');
  expect(parameters.inEqFreq.get()).toBe(1000);
  expect(parameters.inEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.inEqGain.get()).toBe(0);
  expect(parameters.inLowCut.get()).toBe(20);
  expect(parameters.inHighCut.get()).toBe(20000);
  expect(parameters.definition.get()).toBe(0);

  // Non-finite numbers fall back to defaults without corrupting valid neighbours.
  const nonFinite = testState.restore({
    version: 1,
    schema: 3,
    parameters: {
      volume: 7.5,
      inEqFreq: Number.NaN,
      inEqQ: Number.POSITIVE_INFINITY,
      inEqGain: Number.NEGATIVE_INFINITY,
      inLowCut: Number.NaN,
      inHighCut: Number.POSITIVE_INFINITY,
      definition: Number.NaN,
    },
    state: {},
  });
  expect(parameters.volume.get()).toBe(7.5);
  expect(parameters.inEqFreq.get()).toBe(1000);
  expect(parameters.inEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.inEqGain.get()).toBe(0);
  expect(parameters.inLowCut.get()).toBe(20);
  expect(parameters.inHighCut.get()).toBe(20000);
  expect(parameters.definition.get()).toBe(0);
  expect(nonFinite.replaced.map(entry => entry.path)).toEqual(expect.arrayContaining([
    'parameters.inEqFreq', 'parameters.inEqQ', 'parameters.inEqGain',
    'parameters.inLowCut', 'parameters.inHighCut', 'parameters.definition',
  ]));

  // Finite out-of-range values clamp, including Q capped at 4, and stepped values snap.
  const clampedHigh = testState.restore({
    version: 1,
    schema: 3,
    parameters: {
      inEqFreq: 40000,
      inEqQ: 10,
      inEqGain: 24,
      inLowCut: 5000,
      inHighCut: 40000,
      definition: 25,
    },
    state: {},
  });
  expect(parameters.inEqFreq.get()).toBe(20000);
  expect(parameters.inEqQ.get()).toBe(4);
  expect(parameters.inEqGain.get()).toBe(12);
  expect(parameters.inLowCut.get()).toBe(1000);
  expect(parameters.inHighCut.get()).toBe(20000);
  expect(parameters.definition.get()).toBe(10);
  expect(clampedHigh.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.inEqFreq', reason: 'out of range' },
    { path: 'parameters.inEqQ', reason: 'out of range' },
    { path: 'parameters.inEqGain', reason: 'out of range' },
    { path: 'parameters.inLowCut', reason: 'out of range' },
    { path: 'parameters.inHighCut', reason: 'out of range' },
    { path: 'parameters.definition', reason: 'out of range' },
  ]));

  const clampedLow = testState.restore({
    version: 1,
    schema: 3,
    parameters: {
      inEqFreq: 5,
      inEqQ: 0.01,
      inEqGain: -24,
      inLowCut: 5,
      inHighCut: 200,
      definition: -25,
    },
    state: {},
  });
  expect(parameters.inEqFreq.get()).toBe(20);
  expect(parameters.inEqQ.get()).toBe(Math.fround(0.1));
  expect(parameters.inEqGain.get()).toBe(-12);
  expect(parameters.inLowCut.get()).toBe(20);
  expect(parameters.inHighCut.get()).toBe(1000);
  expect(parameters.definition.get()).toBe(-10);
  expect(clampedLow.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.inEqFreq', reason: 'out of range' },
    { path: 'parameters.inEqQ', reason: 'out of range' },
    { path: 'parameters.inEqGain', reason: 'out of range' },
    { path: 'parameters.inLowCut', reason: 'out of range' },
    { path: 'parameters.inHighCut', reason: 'out of range' },
    { path: 'parameters.definition', reason: 'out of range' },
  ]));

  const snapped = testState.restore({
    version: 1,
    schema: 3,
    parameters: { inEqGain: 3.14, definition: -2.56 },
    state: {},
  });
  expect(parameters.inEqGain.get()).toBe(Math.fround(3.1));
  expect(parameters.definition.get()).toBe(Math.fround(-2.6));
  expect(snapped.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.inEqGain', reason: 'off the step grid' },
    { path: 'parameters.definition', reason: 'off the step grid' },
  ]));

  // Malformed current-schema compareOther snapshot members follow Soundor's structured repair
  // while preserving valid neighbouring fields on both sides.
  const snapshotReport = testState.restore({
    version: 1,
    schema: 3,
    parameters: {
      inEq: true,
      inEqType: 'lowShelf',
      inEqFreq: 600,
      inEqQ: 1.5,
      inEqGain: 4.5,
      inLowCut: 120,
      inHighCut: 8000,
      definition: -3,
    },
    state: {
      compareSide: 'b',
      compareOther: {
        volume: 4.5, treble: 7, bass: 3, mid: 5,
        leadDrive: 5, leadMaster: 3.5, master: 4,
        lead: true, rhythmBright: false, leadBright: false, leadFat: false,
        eq: 'in', eq80: 0, eq240: 0, eq750: 0, eq2200: 0, eq6600: 0,
        inputBoost: false, boostType: 'neutral', boostLevel: 12,
        inEq: 'bad',
        inEqType: 'InvalidShape',
        inEqFreq: 'bad',
        inEqQ: 2.2,
        inEqGain: 3.5,
        inLowCut: 250,
        inHighCut: null,
        definition: -1.5,
        preset: { source: 'factory', id: 'clean' },
      },
    },
  });
  expect(snapshotReport.replaced.map(entry => entry.path)).toEqual(expect.arrayContaining([
    'state.compareOther.inEq',
    'state.compareOther.inEqType',
    'state.compareOther.inEqFreq',
    'state.compareOther.inHighCut',
  ]));
  // Valid neighbours in compareOther survive.
  expect(state.compareOther.get()).toMatchObject({
    volume: 4.5,
    inEqQ: Math.fround(2.2),
    inEqGain: 3.5,
    inLowCut: 250,
    definition: -1.5,
    preset: { source: 'factory', id: 'clean' },
  });
  // Active B side was unaffected.
  expect(parameters.inEq.get()).toBe(true);
  expect(parameters.inEqType.get()).toBe('lowShelf');
  expect(parameters.inEqFreq.get()).toBe(600);
  // Switching to A clamps repaired zero structured numbers cleanly through the parameter setters.
  switchCompare('a');
  expect(parameters.inEqQ.get()).toBe(Math.fround(2.2));
  expect(parameters.inEqGain.get()).toBe(3.5);
  expect(parameters.inLowCut.get()).toBe(250);
  expect(parameters.definition.get()).toBe(-1.5);
});
