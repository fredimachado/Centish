import { testState } from '@soundor/testing-library';
import { parameters, type Parameter, type ParameterInfo } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state } from 'soundor:state';
import { expect, test } from 'vitest';

import { switchCompare } from '../compare';

type ChoiceInfo<T extends string> = Extract<ParameterInfo, { type: 'choice' }> & {
  readonly options: readonly { readonly value: T; readonly label: string }[];
};

function expectParameterParity<T>(
  left: Parameter<T>,
  right: Parameter<T>,
  rightId: string,
  rightLabel: string,
  defaultExport: Record<string, unknown>,
) {
  expect(right, rightId).toBeDefined();

  // Every metadata field matches Left except id and label.
  expect(right.id).toBe(rightId);
  expect(right.info).toEqual({
    ...left.info,
    id: rightId,
    label: rightLabel,
  });
  expect(right.info.access).toBe('automatable');

  // Preset inclusion matches Left.
  expect(rightId in defaultExport, `${rightId} in preset`).toBe(true);
  expect(defaultExport[rightId]).toEqual(defaultExport[left.id]);

  // Normalized round trips, endpoints and format/parse parity across all three parameter types.
  for (const norm of [0, 0.25, 0.5, 0.75, 1]) {
    const leftVal = left.fromNormalized(norm);
    const rightVal = right.fromNormalized(norm);
    expect(rightVal, `${rightId} fromNormalized(${norm})`).toBe(leftVal);
    expect(right.toNormalized(rightVal), `${rightId} toNormalized(${String(rightVal)})`)
      .toBe(left.toNormalized(leftVal));

    const leftText = left.format(leftVal);
    const rightText = right.format(rightVal);
    expect(rightText, `${rightId} format(${String(rightVal)})`).toBe(leftText);

    const leftParsed = left.parse(leftText);
    const rightParsed = right.parse(rightText);
    expect(rightParsed, `${rightId} parse(${JSON.stringify(rightText)})`).toBe(leftParsed);
    expect(rightParsed, `${rightId} parse(${JSON.stringify(rightText)}) non-null`).not.toBeNull();
    if (rightParsed === null) continue;

    // Parsed text round-trips cleanly: exact for discrete/stepped/endpoint values,
    // and idempotent after display rounding for continuous unstepped floats.
    if (
      left.info.type !== 'float32'
      || left.info.step !== undefined
      || norm === 0
      || norm === 1
    ) {
      expect(rightParsed, `${rightId} parse(format(${String(rightVal)}))`).toBe(rightVal);
    } else {
      expect(
        right.parse(right.format(rightParsed)),
        `${rightId} round-trip(${JSON.stringify(rightText)})`,
      ).toBe(rightParsed);
    }
  }
}

function expectChoiceParity<T extends string>(
  left: Parameter<T, ChoiceInfo<T>>,
  right: Parameter<T, ChoiceInfo<T>>,
) {
  expect(right.info.options).toEqual(left.info.options);
  for (const option of left.info.options) {
    const leftText = left.format(option.value);
    const rightText = right.format(option.value);
    expect(rightText, `${right.id} format(${option.value})`).toBe(leftText);
    expect(right.parse(option.label), `${right.id} parse(${option.label})`).toBe(left.parse(option.label));
    expect(right.parse(rightText), `${right.id} parse(${rightText})`).toBe(option.value);
  }
}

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
    schema: 4,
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
    schema: 4,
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
    schema: 4,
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
    schema: 4,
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
    schema: 4,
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
    schema: 4,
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
        rightInputBoost: false, rightBoostType: 'neutral', rightBoostLevel: 12,
        rightInEq: false, rightInEqType: 'peaking', rightInEqFreq: 1000, rightInEqQ: Math.fround(0.707),
        rightInEqGain: 0, rightInLowCut: 20, rightInHighCut: 20000, rightDefinition: 0,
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

test('right Input parameters match the released Left contract', () => {
  const defaultExport = JSON.parse(
    presets.export(presets.list().find(entry => entry.ref.id === 'default')!.ref).text,
  ).parameters as Record<string, unknown>;

  expectParameterParity(parameters.inputBoost, parameters.rightInputBoost, 'rightInputBoost', 'Input Boost R', defaultExport);
  expectParameterParity(parameters.boostType, parameters.rightBoostType, 'rightBoostType', 'Boost Type R', defaultExport);
  expectParameterParity(parameters.boostLevel, parameters.rightBoostLevel, 'rightBoostLevel', 'Boost Level R', defaultExport);
  expectParameterParity(parameters.inEq, parameters.rightInEq, 'rightInEq', 'Input EQ R', defaultExport);
  expectParameterParity(parameters.inEqType, parameters.rightInEqType, 'rightInEqType', 'EQ Type R', defaultExport);
  expectParameterParity(parameters.inEqFreq, parameters.rightInEqFreq, 'rightInEqFreq', 'EQ Frequency R', defaultExport);
  expectParameterParity(parameters.inEqQ, parameters.rightInEqQ, 'rightInEqQ', 'EQ Q R', defaultExport);
  expectParameterParity(parameters.inEqGain, parameters.rightInEqGain, 'rightInEqGain', 'EQ Gain R', defaultExport);
  expectParameterParity(parameters.inLowCut, parameters.rightInLowCut, 'rightInLowCut', 'Low Cut R', defaultExport);
  expectParameterParity(parameters.inHighCut, parameters.rightInHighCut, 'rightInHighCut', 'High Cut R', defaultExport);
  expectParameterParity(parameters.definition, parameters.rightDefinition, 'rightDefinition', 'Definition R', defaultExport);

  expectChoiceParity(parameters.boostType, parameters.rightBoostType);
  expectChoiceParity(parameters.inEqType, parameters.rightInEqType);

  // Right cut endpoints and adjacent representable float32 values match Left exactly.
  expect(parameters.rightInLowCut.format(20)).toBe('Off');
  expect(parameters.rightInHighCut.format(20000)).toBe('Off');
  expect(parameters.rightInLowCut.format(1000)).toBe('1000.0 Hz');
  expect(parameters.rightInHighCut.format(1000)).toBe('1000.0 Hz');

  const lowestActive = nextFloat32Up(20);
  expect(parameters.rightInLowCut.format(lowestActive)).toBe(parameters.inLowCut.format(lowestActive));
  expect(parameters.rightInLowCut.parse(parameters.rightInLowCut.format(lowestActive))).toBe(lowestActive);

  const highestActive = nextFloat32Down(20000);
  expect(parameters.rightInHighCut.format(highestActive)).toBe(parameters.inHighCut.format(highestActive));
  expect(parameters.rightInHighCut.parse(parameters.rightInHighCut.format(highestActive))).toBe(highestActive);

  for (const offText of ['off', 'Off', ' OFF ', '\tOfF\t']) {
    expect(parameters.rightInLowCut.parse(offText), offText).toBe(20);
    expect(parameters.rightInHighCut.parse(offText), offText).toBe(20000);
    expect(parameters.rightInEqFreq.parse(offText), `right freq ${offText}`).toBeNull();
    expect(parameters.rightInEqQ.parse(offText), `right q ${offText}`).toBeNull();
    expect(parameters.rightInEqGain.parse(offText), `right gain ${offText}`).toBeNull();
    expect(parameters.rightDefinition.parse(offText), `right def ${offText}`).toBeNull();
  }
  for (const invalid of ['', 'Off Hz', '150 dB', 'abc', 'NaN', 'Infinity']) {
    expect(parameters.rightInLowCut.parse(invalid)).toBeNull();
    expect(parameters.rightInHighCut.parse(invalid)).toBeNull();
  }
  expect(parameters.rightInLowCut.parse('19.9')).toBeNull();
  expect(parameters.rightInLowCut.parse('1000.1')).toBeNull();
  expect(parameters.rightInHighCut.parse('999.9')).toBeNull();
  expect(parameters.rightInHighCut.parse('20000.1')).toBeNull();
  expect(parameters.rightInEqQ.format(parameters.rightInEqQ.info.default)).toBe('0.707');
  expect(parameters.rightInEqQ.format(0.1)).toBe('0.100');
  expect(parameters.rightInEqQ.format(4)).toBe('4.000');
});

test('right parameter and snapshot repair follow Soundor', () => {
  parameters.rightInputBoost.set(true);
  parameters.rightBoostType.set('t808');
  parameters.rightBoostLevel.set(19.5);
  parameters.rightInEq.set(true);
  parameters.rightInEqType.set('highShelf');
  parameters.rightInEqFreq.set(3200);
  parameters.rightInEqQ.set(2.5);
  parameters.rightInEqGain.set(6);
  parameters.rightInLowCut.set(300);
  parameters.rightInHighCut.set(5000);
  parameters.rightDefinition.set(4);

  // Missing top-level Right keys in schema 4 receive configured defaults, not zero.
  const missing = testState.restore({
    version: 1,
    schema: 4,
    parameters: { volume: 4, inputBoost: true, boostLevel: 18, inEqFreq: 650 },
    state: {},
  });
  expect(missing.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.rightInputBoost', reason: 'missing' },
    { path: 'parameters.rightBoostType', reason: 'missing' },
    { path: 'parameters.rightBoostLevel', reason: 'missing' },
    { path: 'parameters.rightInEq', reason: 'missing' },
    { path: 'parameters.rightInEqType', reason: 'missing' },
    { path: 'parameters.rightInEqFreq', reason: 'missing' },
    { path: 'parameters.rightInEqQ', reason: 'missing' },
    { path: 'parameters.rightInEqGain', reason: 'missing' },
    { path: 'parameters.rightInLowCut', reason: 'missing' },
    { path: 'parameters.rightInHighCut', reason: 'missing' },
    { path: 'parameters.rightDefinition', reason: 'missing' },
  ]));
  expect(parameters.inputBoost.get()).toBe(true);
  expect(parameters.boostLevel.get()).toBe(18);
  expect(parameters.inEqFreq.get()).toBe(650);
  expect(parameters.rightInputBoost.get()).toBe(false);
  expect(parameters.rightBoostType.get()).toBe('neutral');
  expect(parameters.rightBoostLevel.get()).toBe(12);
  expect(parameters.rightInEq.get()).toBe(false);
  expect(parameters.rightInEqType.get()).toBe('peaking');
  expect(parameters.rightInEqFreq.get()).toBe(1000);
  expect(parameters.rightInEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.rightInEqGain.get()).toBe(0);
  expect(parameters.rightInLowCut.get()).toBe(20);
  expect(parameters.rightInHighCut.get()).toBe(20000);
  expect(parameters.rightDefinition.get()).toBe(0);

  // Wrong types, unknown/wrong-case choices, wrong-case keys and extra keys; valid neighbours stay.
  const invalid = testState.restore({
    version: 1,
    schema: 4,
    parameters: {
      volume: 6.5,
      inputBoost: true,
      rightInputBoost: 'yes',
      rightBoostType: 'T808',
      rightBoostLevel: null,
      rightInEq: 'true',
      rightInEqType: 'Peaking',
      rightInEqFreq: '1000',
      rightInEqQ: null,
      rightInEqGain: true,
      rightInLowCut: {},
      rightInHighCut: 'Off',
      rightDefinition: [],
      RightInputBoost: true,
      RightInEqFreq: 500,
      mysteryRight: 9,
    },
    state: {},
  });
  expect(invalid.ignored).toEqual(expect.arrayContaining([
    'parameters.RightInputBoost', 'parameters.RightInEqFreq', 'parameters.mysteryRight',
  ]));
  expect(invalid.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.rightInputBoost', reason: 'wrong type' },
    { path: 'parameters.rightBoostType', reason: 'unknown value' },
    { path: 'parameters.rightBoostLevel', reason: 'wrong type' },
    { path: 'parameters.rightInEq', reason: 'wrong type' },
    { path: 'parameters.rightInEqType', reason: 'unknown value' },
    { path: 'parameters.rightInEqFreq', reason: 'wrong type' },
    { path: 'parameters.rightInEqQ', reason: 'wrong type' },
    { path: 'parameters.rightInEqGain', reason: 'wrong type' },
    { path: 'parameters.rightInLowCut', reason: 'wrong type' },
    { path: 'parameters.rightInHighCut', reason: 'wrong type' },
    { path: 'parameters.rightDefinition', reason: 'wrong type' },
  ]));
  expect(parameters.volume.get()).toBe(6.5);
  expect(parameters.inputBoost.get()).toBe(true);
  expect(parameters.rightInputBoost.get()).toBe(false);
  expect(parameters.rightBoostType.get()).toBe('neutral');
  expect(parameters.rightBoostLevel.get()).toBe(12);
  expect(parameters.rightInEq.get()).toBe(false);
  expect(parameters.rightInEqType.get()).toBe('peaking');
  expect(parameters.rightInEqFreq.get()).toBe(1000);
  expect(parameters.rightInEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.rightInEqGain.get()).toBe(0);
  expect(parameters.rightInLowCut.get()).toBe(20);
  expect(parameters.rightInHighCut.get()).toBe(20000);
  expect(parameters.rightDefinition.get()).toBe(0);

  // Out-of-range values clamp and stepped values snap.
  const clamped = testState.restore({
    version: 1,
    schema: 4,
    parameters: {
      rightBoostLevel: 30,
      rightInEqFreq: 5,
      rightInEqQ: 10,
      rightInEqGain: -24,
      rightInLowCut: 5000,
      rightInHighCut: 200,
      rightDefinition: 25,
    },
    state: {},
  });
  expect(parameters.rightBoostLevel.get()).toBe(24);
  expect(parameters.rightInEqFreq.get()).toBe(20);
  expect(parameters.rightInEqQ.get()).toBe(4);
  expect(parameters.rightInEqGain.get()).toBe(-12);
  expect(parameters.rightInLowCut.get()).toBe(1000);
  expect(parameters.rightInHighCut.get()).toBe(1000);
  expect(parameters.rightDefinition.get()).toBe(10);
  expect(clamped.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.rightBoostLevel', reason: 'out of range' },
    { path: 'parameters.rightInEqFreq', reason: 'out of range' },
    { path: 'parameters.rightInEqQ', reason: 'out of range' },
    { path: 'parameters.rightInEqGain', reason: 'out of range' },
    { path: 'parameters.rightInLowCut', reason: 'out of range' },
    { path: 'parameters.rightInHighCut', reason: 'out of range' },
    { path: 'parameters.rightDefinition', reason: 'out of range' },
  ]));

  const snapped = testState.restore({
    version: 1,
    schema: 4,
    parameters: { rightBoostLevel: 12.34, rightInEqGain: 3.14, rightDefinition: -2.56 },
    state: {},
  });
  expect(parameters.rightBoostLevel.get()).toBe(Math.fround(12.3));
  expect(parameters.rightInEqGain.get()).toBe(Math.fround(3.1));
  expect(parameters.rightDefinition.get()).toBe(Math.fround(-2.6));
  expect(snapped.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.rightBoostLevel', reason: 'off the step grid' },
    { path: 'parameters.rightInEqGain', reason: 'off the step grid' },
    { path: 'parameters.rightDefinition', reason: 'off the step grid' },
  ]));

  // Invalid document envelopes are rejected without altering active Right values.
  parameters.rightInputBoost.set(true);
  parameters.rightBoostType.set('acBoost');
  parameters.rightBoostLevel.set(16.5);
  parameters.rightInEq.set(true);
  parameters.rightInEqFreq.set(2400);
  for (const bad of [
    '{not json',
    JSON.stringify({ version: 99, schema: 4, parameters: { rightInputBoost: false }, state: {} }),
    JSON.stringify({ version: 1, kind: 'preset', schema: 4, name: 'X', parameters: { rightInputBoost: false } }),
  ]) {
    expect(() => testState.restore(bad)).toThrow();
    expect(parameters.rightInputBoost.get()).toBe(true);
    expect(parameters.rightBoostType.get()).toBe('acBoost');
    expect(parameters.rightBoostLevel.get()).toBe(Math.fround(16.5));
    expect(parameters.rightInEq.get()).toBe(true);
    expect(parameters.rightInEqFreq.get()).toBe(2400);
  }

  // Missing and malformed schema-4 compareOther Right members repair to the struct type's
  // zero value (not configured parameter defaults), while valid neighbours stay intact.
  const snapshotReport = testState.restore({
    version: 1,
    schema: 4,
    parameters: {
      rightInputBoost: true,
      rightBoostType: 'trebleBoost',
      rightBoostLevel: 7.5,
      rightInEq: true,
      rightInEqType: 'highShelf',
      rightInEqFreq: 3600,
    },
    state: {
      compareSide: 'b',
      compareOther: {
        volume: 4.5, treble: 7, bass: 3, mid: 5,
        leadDrive: 5, leadMaster: 3.5, master: 4,
        lead: true, rhythmBright: false, leadBright: false, leadFat: false,
        eq: 'in', eq80: 0, eq240: 0, eq750: 0, eq2200: 0, eq6600: 0,
        inputBoost: true, boostType: 't808', boostLevel: 15,
        inEq: true, inEqType: 'lowShelf', inEqFreq: 750, inEqQ: 1.5,
        inEqGain: 4, inLowCut: 180, inHighCut: 9000, definition: 3,
        rightInputBoost: 'bad',
        rightBoostType: 'T808',
        // rightBoostLevel intentionally missing -> struct zero value (0), not 12
        rightInEq: 'bad',
        rightInEqType: 'InvalidShape',
        // rightInEqFreq intentionally missing -> struct zero value (0), not 1000
        rightInEqQ: 2.4,
        rightInEqGain: -3.5,
        rightInLowCut: 220,
        rightInHighCut: null,
        rightDefinition: 2.5,
        preset: { source: 'factory', id: 'clean' },
      },
    },
  });
  expect(snapshotReport.replaced).toEqual(expect.arrayContaining([
    { path: 'state.compareOther.rightInputBoost', reason: 'wrong type' },
    { path: 'state.compareOther.rightBoostType', reason: 'unknown value' },
    { path: 'state.compareOther.rightBoostLevel', reason: 'missing' },
    { path: 'state.compareOther.rightInEq', reason: 'wrong type' },
    { path: 'state.compareOther.rightInEqType', reason: 'unknown value' },
    { path: 'state.compareOther.rightInEqFreq', reason: 'missing' },
    { path: 'state.compareOther.rightInHighCut', reason: 'wrong type' },
  ]));
  expect(state.compareOther.get()).toMatchObject({
    inputBoost: true,
    boostType: 't808',
    boostLevel: 15,
    rightInputBoost: false,
    rightBoostType: 'neutral',
    rightBoostLevel: 0,
    rightInEq: false,
    rightInEqType: 'peaking',
    rightInEqFreq: 0,
    rightInEqQ: Math.fround(2.4),
    rightInEqGain: -3.5,
    rightInLowCut: 220,
    rightInHighCut: 0,
    rightDefinition: 2.5,
    preset: { source: 'factory', id: 'clean' },
  });
  // Active B side stayed untouched.
  expect(parameters.rightInputBoost.get()).toBe(true);
  expect(parameters.rightBoostType.get()).toBe('trebleBoost');
  expect(parameters.rightBoostLevel.get()).toBe(7.5);
  expect(parameters.rightInEqFreq.get()).toBe(3600);
  // Switching to A clamps zeroed structured numbers cleanly through the parameter setters.
  switchCompare('a');
  expect(parameters.rightBoostLevel.get()).toBe(0);
  expect(parameters.rightInEqFreq.get()).toBe(20);
  expect(parameters.rightInHighCut.get()).toBe(1000);
  expect(parameters.rightInEqQ.get()).toBe(Math.fround(2.4));
  expect(parameters.rightInEqGain.get()).toBe(-3.5);
  expect(parameters.rightInLowCut.get()).toBe(220);
  expect(parameters.rightDefinition.get()).toBe(2.5);
});
