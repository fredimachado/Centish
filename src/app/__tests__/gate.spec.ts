import { testPresets, testState } from '@soundor/testing-library';
import { history } from 'soundor:history';
import { parameters } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { expect, test } from 'vitest';

import { capture, copyCompare, switchCompare } from '../compare';
import { loadPreset, reset } from '../toolbar';

test('Gate exposes the permanent range, default and display', () => {
  expect(parameters.gate.info).toEqual({
    id: 'gate',
    label: 'Gate',
    access: 'automatable',
    type: 'float32',
    min: -90,
    max: -20,
    default: -40,
    preset: false,
    step: 0.1,
    unit: 'dB',
  });
  expect(parameters.gate.get()).toBe(-40);
  expect(parameters.gate.toNormalized(-90)).toBe(0);
  expect(parameters.gate.toNormalized(-20)).toBe(1);
  expect(parameters.gate.fromNormalized(0)).toBe(-90);
  expect(parameters.gate.fromNormalized(1)).toBe(-20);

  expect(parameters.gate.format(-90)).toBe('Off');
  expect(parameters.gate.format(-89.9)).toBe('-89.9 dB');
  expect(parameters.gate.format(-40)).toBe('-40.0 dB');
  expect(parameters.gate.format(-20)).toBe('-20.0 dB');

  for (let i = 0; i <= 700; i += 1) {
    const value = Math.fround(-90 + i / 10);
    const formatted = parameters.gate.format(value);
    if (i === 0) expect(formatted).toBe('Off');
    else expect(formatted).toMatch(/^-\d+\.\d dB$/);
    const parsed = parameters.gate.parse(formatted);
    expect(parsed, `step ${i} (${formatted})`).not.toBeNull();
    expect(parsed!).toBeCloseTo(value, 4);
  }
});

test('Gate accepts Off and numeric text and rejects invalid edits', () => {
  parameters.gate.set(-35);
  expect(parameters.gate.parse('off')).toBe(-90);
  expect(parameters.gate.parse(' OFF ')).toBe(-90);
  expect(parameters.gate.parse('-40')).toBe(-40);
  expect(parameters.gate.parse('-40.1 DB')).toBeCloseTo(-40.1, 4);
  expect(parameters.gate.parse('-39.44')).toBeCloseTo(-39.4, 4);

  for (const invalid of [
    '',
    '   ',
    'Off dB',
    '-40 dB dB',
    '-40 dbx',
    'abc',
    'NaN',
    'Infinity',
    '-Infinity',
    '-91',
    '-19',
  ]) {
    expect(parameters.gate.parse(invalid), JSON.stringify(invalid)).toBeNull();
  }
  expect(parameters.gate.get()).toBe(-35);
});

test('an old document replaces Gate with its default', () => {
  parameters.gate.set(-20);
  expect(parameters.gate.get()).toBe(-20);

  const report = testState.restore({
    version: 1,
    schema: 1,
    parameters: { input: 3 },
    state: {},
  });

  expect(parameters.gate.get()).toBe(-40);
  expect(parameters.input.get()).toBe(3);
  expect(report.replaced).toContainEqual({
    path: 'parameters.gate',
    reason: 'missing',
  });
});

test('Gate restoration follows Soundor\'s numeric recovery rules', () => {
  // Wrong types and null replace with default.
  for (const bad of [null, '-40', true] as const) {
    parameters.gate.set(-25);
    const report = testState.restore({
      version: 1,
      schema: 1,
      parameters: { gate: bad, input: 2 },
      state: {},
    });
    expect(parameters.gate.get()).toBe(-40);
    expect(parameters.input.get()).toBe(2);
    expect(report.replaced).toContainEqual(
      expect.objectContaining({ path: 'parameters.gate' }),
    );
  }

  // Wrong casing and extra unknown key are ignored; missing gate defaults.
  parameters.gate.set(-25);
  const unknownReport = testState.restore({
    version: 1,
    schema: 1,
    parameters: { Gate: -30, mystery: 1, input: -4 },
    state: {},
  });
  expect(parameters.gate.get()).toBe(-40);
  expect(parameters.input.get()).toBe(-4);
  expect(unknownReport.replaced).toContainEqual({
    path: 'parameters.gate',
    reason: 'missing',
  });
  expect(unknownReport.ignored).toEqual(
    expect.arrayContaining(['parameters.Gate', 'parameters.mystery']),
  );

  // Out-of-range numbers clamp, off-grid numbers snap.
  const lowReport = testState.restore({
    version: 1,
    schema: 1,
    parameters: { gate: -120 },
    state: {},
  });
  expect(parameters.gate.get()).toBe(-90);
  expect(lowReport.ignored).toEqual([]);

  const highReport = testState.restore({
    version: 1,
    schema: 1,
    parameters: { gate: 0 },
    state: {},
  });
  expect(parameters.gate.get()).toBe(-20);
  expect(highReport.ignored).toEqual([]);

  const snapReport = testState.restore({
    version: 1,
    schema: 1,
    parameters: { gate: -39.44 },
    state: {},
  });
  expect(parameters.gate.get()).toBeCloseTo(-39.4, 4);
  expect(snapReport.ignored).toEqual([]);
});

test('Gate stays with the session across load, switch and copy', async () => {
  const lead = presets.list().find(entry => entry.ref.id === 'lead')!;
  const clean = presets.list().find(entry => entry.ref.id === 'clean')!;
  const { text } = presets.export(clean.ref);
  await testPresets.write('My Clean', JSON.stringify({ ...JSON.parse(text), name: 'My Clean' }));
  const userPreset = presets.list().find(entry => entry.ref.source === 'user' && entry.name === 'My Clean')!;

  parameters.gate.set(-25);
  expect(presets.getSnapshot().modified).toBe(false);
  expect(capture()).not.toHaveProperty('gate');

  loadPreset(lead);
  expect(parameters.gate.get()).toBe(-25);
  expect(presets.getSnapshot()).toMatchObject({ selected: lead.ref, modified: false });

  loadPreset(userPreset);
  expect(parameters.gate.get()).toBe(-25);
  expect(presets.getSnapshot()).toMatchObject({ selected: userPreset.ref, modified: false });

  switchCompare('b');
  expect(parameters.gate.get()).toBe(-25);
  parameters.gate.set(-90);
  expect(presets.getSnapshot().modified).toBe(false);
  copyCompare();
  expect(parameters.gate.get()).toBe(-90);
  switchCompare('a');
  expect(parameters.gate.get()).toBe(-90);
  copyCompare();
  expect(parameters.gate.get()).toBe(-90);

  reset();
  expect(parameters.gate.get()).toBe(-40);
  history.undo();
  expect(parameters.gate.get()).toBe(-90);
});
