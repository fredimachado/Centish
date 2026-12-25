import { testParameters, testPresets, testState } from '@soundor/testing-library';
import { history } from 'soundor:history';
import { parameters, type ParameterInfo } from 'soundor:parameters';
import { presets } from 'soundor:presets';
import { state, type CompareSnapshot } from 'soundor:state';
import { expect, test } from 'vitest';

import { capture, copyCompare, frontPanel, switchCompare } from '../compare';
import { loadPreset, reset, stepPreset } from '../toolbar';

const all = Object.values(parameters);
const panelIds = Object.keys(frontPanel);
const panel = all.filter(parameter => panelIds.includes(parameter.info.id));
// The setup around the amp, which neither presets nor A/B touch.
const setup = [parameters.input, parameters.gate, parameters.output, parameters.cab,
  parameters.double, parameters.spread, parameters.oversampling, parameters.bypass];

/** A valid value that is not the parameter's default. */
function elsewhere(info: ParameterInfo): number | boolean | string {
  if (info.type === 'boolean') return !info.default;
  if (info.type === 'choice') return info.options.find(option => option.value !== info.default)!.value;
  return info.default === info.max ? info.min : info.max;
}

/** Every parameter's value, by id. */
const values = () => Object.fromEntries(all.map(parameter => [parameter.info.id, parameter.get()]));

/** A factory preset from the list, and its values as a preset file holds them. */
function preset(id: string) {
  const entry = presets.list().find(candidate => candidate.ref.source === 'factory' && candidate.ref.id === id)!;
  const expected = JSON.parse(presets.export(entry.ref).text).parameters as Record<string, unknown>;
  return { entry, expected };
}

function expectPanel(expected: Record<string, unknown>) {
  for (const parameter of panel) {
    const want = expected[parameter.info.id];
    if (typeof want === 'number') expect(parameter.get(), parameter.info.id).toBe(Math.fround(want));
    else expect(parameter.get(), parameter.info.id).toBe(want);
  }
}

const selection = () => presets.getSnapshot();
const first = () => presets.list()[0]!.ref;

/** Gives the plugin a user preset file named `name`, with a factory preset's values. */
async function seedUserPreset(name: string, from: string) {
  const { text } = presets.export(preset(from).entry.ref);
  await testPresets.write(name, JSON.stringify({ ...JSON.parse(text), name }));
  const entry = presets.list().find(candidate => candidate.ref.source === 'user' && candidate.name === name);
  expect(entry, `user preset ${name}`).toBeDefined();
  return entry!;
}

test('the presets hold the front panel and nothing else, and a fresh amp is on the first, the defaults', () => {
  const list = presets.list();
  expect(list.map(entry => entry.ref.id)).toEqual(['default', 'clean', 'breakup', 'crunch', 'lead', 'scoop', 'panel']);
  for (const entry of list) expect(Object.keys(preset(entry.ref.id).expected).sort()).toEqual([...panelIds].sort());
  expect(preset('default').expected).toEqual(Object.fromEntries(panel.map(p => [p.info.id, p.info.default])));
  expect(selection()).toMatchObject({ selected: first(), modified: false });
});

test('a preset writes the front panel only: the setup and the other A/B side stay', () => {
  for (const parameter of setup) parameter.set(elsewhere(parameter.info) as never);
  switchCompare('b');
  parameters.treble.set(1.2);
  const other = state.compareOther.get();
  const before = values();
  const aroundAmp = setup.map(parameter => parameter.get());

  for (const entry of presets.list()) {
    const { expected } = preset(entry.ref.id);
    loadPreset(entry);
    expectPanel(expected);
    expect(setup.map(parameter => parameter.get())).toEqual(aroundAmp);
    expect(state.compareOther.get()).toEqual(other);
    expect(state.compareSide.get()).toBe('b');
    expect(selection()).toMatchObject({ selected: entry.ref, name: entry.name, modified: false });
  }
  // Back through every load, everything is as it was.
  while (history.undoLabel()?.startsWith('Load ')) history.undo();
  expect(values()).toEqual(before);
});

test('a preset load is one undo step that restores the panel and the selection', () => {
  const { entry, expected } = preset('lead');
  parameters.volume.set(1.1);
  const before = values();
  loadPreset(entry);
  expectPanel(expected);
  expect(history.undoLabel()).toBe(`Load ${entry.name}`);

  history.undo();
  expect(values()).toEqual(before);
  expect(selection()).toMatchObject({ selected: first(), modified: true });
  expect(history.canUndo()).toBe(false);

  history.redo();
  expectPanel(expected);
  expect(selection()).toMatchObject({ selected: entry.ref, modified: false });
});

test('previous and next walk the list and wrap around', () => {
  const list = presets.list();
  stepPreset(-1);
  expect(selection().selected).toEqual(list.at(-1)!.ref);
  stepPreset(1);
  expect(selection().selected).toEqual(list[0]!.ref);
  stepPreset(1);
  expect(selection().selected).toEqual(list[1]!.ref);
  expect(history.undoLabel()).toBe(`Load ${list[1]!.name}`);
});

test('the first switch to B copies A and changes nothing on the panel', () => {
  const { entry } = preset('crunch');
  loadPreset(entry);
  parameters.mid.set(9.9);
  const a = values();
  expect(state.compareOther.get()).toBeNull();

  switchCompare('b');
  expect(values()).toEqual(a);
  expect(state.compareSide.get()).toBe('b');
  expect(state.compareOther.get()).toEqual(capture());
  expect(state.compareOther.get()?.preset).toEqual({ source: 'factory', id: 'crunch' });
  expect(selection()).toMatchObject({ selected: entry.ref, modified: true });
  expect(history.undoLabel()).toBe('Switch to B');
});

test('each side keeps its own edits and its preset', () => {
  const crunch = preset('crunch');
  const lead = preset('lead');
  loadPreset(crunch.entry);
  switchCompare('b');
  loadPreset(lead.entry);
  parameters.leadDrive.set(9.1);
  const b = values();

  switchCompare('a');
  expectPanel(crunch.expected);
  expect(selection()).toMatchObject({ selected: crunch.entry.ref, name: crunch.entry.name, modified: false });
  expect(state.compareOther.get()).toMatchObject({
    leadDrive: Math.fround(9.1), preset: { source: 'factory', id: 'lead' },
  });

  switchCompare('b');
  expect(values()).toEqual(b);
  expect(selection()).toMatchObject({ selected: lead.entry.ref, name: lead.entry.name, modified: true });
});

test('switching is one undo step, and so is the switch back', () => {
  const lead = preset('lead');
  switchCompare('b');
  loadPreset(lead.entry);
  switchCompare('a');
  const a = values();
  expect(history.undoLabel()).toBe('Switch to A');

  history.undo();
  expectPanel(lead.expected);
  expect(state.compareSide.get()).toBe('b');
  expect(selection().selected).toEqual(lead.entry.ref);
  expect(history.undoLabel()).toBe(`Load ${lead.entry.name}`);

  history.redo();
  expect(values()).toEqual(a);
  expect(state.compareSide.get()).toBe('a');
  expect(selection().selected).toEqual(first());
  // Showing the side that shows already does nothing.
  switchCompare('a');
  expect(history.undoLabel()).toBe('Switch to A');
  expect(history.canRedo()).toBe(false);
});

test('copy puts the setup showing on the other side, as one undo step', () => {
  const scoop = preset('scoop');
  switchCompare('b');
  switchCompare('a');
  loadPreset(scoop.entry);
  parameters.bass.set(0.3);

  copyCompare();
  expect(history.undoLabel()).toBe('Copy A to B');
  const copied = state.compareOther.get() as CompareSnapshot;
  expect(copied).toEqual(capture());
  expect(copied.preset).toEqual({ source: 'factory', id: 'scoop' });

  switchCompare('b');
  expect(selection()).toMatchObject({ selected: scoop.entry.ref, modified: true });
  expect(parameters.bass.get()).toBe(Math.fround(0.3));
  parameters.bass.set(7);
  copyCompare();
  expect(history.undoLabel()).toBe('Copy B to A');
  expect(state.compareOther.get()?.bass).toBe(7);

  history.undo();
  expect(state.compareOther.get()).toEqual(copied);
  expect(parameters.bass.get()).toBe(7);
});

test('Reset puts every parameter back on the side showing and selects the Default preset, the other side stays', () => {
  switchCompare('b');
  loadPreset(preset('lead').entry);
  for (const parameter of all) parameter.set(elsewhere(parameter.info) as never);
  const other = state.compareOther.get();
  const before = values();

  reset();
  for (const parameter of all) expect(parameter.get()).toBe(parameter.info.default);
  expect(selection()).toMatchObject({ selected: first(), modified: false });
  expect(state.compareOther.get()).toEqual(other);
  expect(state.compareSide.get()).toBe('b');
  expect(history.undoLabel()).toBe('Reset amp');

  history.undo();
  expect(values()).toEqual(before);
  expect(selection()).toMatchObject({ selected: preset('lead').entry.ref, modified: true });
});

test('a user preset is stepped to, remembered by its side, and a deleted one does not stop a switch', async () => {
  const mine = await seedUserPreset('My Lead', 'lead');
  const list = presets.list();
  expect(list.at(-1)).toEqual(mine);
  stepPreset(-1);
  expect(selection()).toMatchObject({ selected: mine.ref, name: 'My Lead', modified: false });
  expectPanel(preset('lead').expected);
  stepPreset(1);
  expect(selection().selected).toEqual(list[0]!.ref);
  stepPreset(-1);

  switchCompare('b');
  loadPreset(preset('clean').entry);
  switchCompare('a');
  expect(selection().selected).toEqual(mine.ref);
  expect(state.compareOther.get()?.preset).toEqual({ source: 'factory', id: 'clean' });
  switchCompare('b');
  expect(state.compareOther.get()?.preset).toEqual(mine.ref);

  // A, on the user preset, is behind; the preset goes.
  await testPresets.write('My Lead', null);
  expect(presets.list().some(entry => entry.ref.source === 'user')).toBe(false);
  switchCompare('a');
  expectPanel(preset('lead').expected);
  expect(state.compareSide.get()).toBe('a');
  // Soundor cannot select none: the selection stays on B's preset.
  expect(selection().selected).toEqual(preset('clean').entry.ref);
});

test('a current session restores both boost and input EQ setups', () => {
  const crunch = preset('crunch');
  const lead = preset('lead');
  parameters.gate.set(-20);
  const a = {
    ...crunch.expected,
    treble: 2.5,
    inputBoost: false,
    boostType: 'trebleBoost',
    boostLevel: 0,
    inEq: false,
    inEqType: 'lowShelf',
    inEqFreq: 640,
    inEqQ: Math.fround(1.4),
    inEqGain: -4.5,
    inLowCut: 180,
    inHighCut: 6500,
    definition: -3.2,
    rightInputBoost: true,
    rightBoostType: 'acBoost',
    rightBoostLevel: 14.5,
    rightInEq: true,
    rightInEqType: 'highShelf',
    rightInEqFreq: 3100,
    rightInEqQ: Math.fround(2.1),
    rightInEqGain: 3.5,
    rightInLowCut: 110,
    rightInHighCut: 11000,
    rightDefinition: 2.2,
    preset: { source: 'factory', id: 'crunch' },
  };
  const b = {
    ...lead.expected,
    inputBoost: true,
    boostType: 't808',
    boostLevel: 17.3,
    inEq: true,
    inEqType: 'highShelf',
    inEqFreq: 2400,
    inEqQ: Math.fround(2.5),
    inEqGain: 5.5,
    inLowCut: 300,
    inHighCut: 9000,
    definition: 4.1,
    rightInputBoost: false,
    rightBoostType: 'superOd',
    rightBoostLevel: 6.2,
    rightInEq: false,
    rightInEqType: 'peaking',
    rightInEqFreq: 950,
    rightInEqQ: Math.fround(1.2),
    rightInEqGain: -2.4,
    rightInLowCut: 75,
    rightInHighCut: 7800,
    rightDefinition: -1.8,
  };
  const report = testState.restore({
    version: 1,
    schema: 5,
    preset: { source: 'factory', id: 'lead', name: lead.entry.name },
    parameters: { ...b, input: 3, cab: false },
    state: {
      compareSide: 'b', compareOther: a,
      irLeft: [], irRight: [], irLeftTrim: 0, irRightTrim: 0, irLinked: true, irStereo: false,
    },
  });

  expect(report).toMatchObject({ ignored: [] });
  expect(report.replaced.filter(entry => entry.path.startsWith('state.'))).toEqual([]);
  expect(parameters.gate.get()).toBe(-40);
  expect(state.compareSide.get()).toBe('b');
  expectPanel(b);
  expect(selection()).toMatchObject({ selected: lead.entry.ref, modified: true });
  expect(history.canUndo()).toBe(false);

  switchCompare('a');
  expectPanel(a);
  expect(parameters.boostLevel.get()).toBe(0);
  expect(parameters.input.get()).toBe(3);
  expect(parameters.cab.get()).toBe(false);
  expect(selection()).toMatchObject({ selected: crunch.entry.ref, modified: true });
  switchCompare('b');
  expectPanel(b);
  expect(selection()).toMatchObject({ selected: lead.entry.ref, modified: true });
});

test('a session saved before presets and A/B restores to A, B unused, and the preset its values match', () => {
  const lead = preset('lead');
  parameters.gate.set(-20);
  const report = testState.restore({ version: 1, parameters: { ...lead.expected, output: -6 }, state: {} });
  expect(report.ignored).toEqual([]);
  expect(report.replaced.map(entry => entry.path))
    .toEqual(expect.arrayContaining(['parameters.gate', 'state.compareSide', 'state.compareOther']));
  expect(parameters.gate.get()).toBe(-40);
  expect(state.compareSide.get()).toBe('a');
  expect(state.compareOther.get()).toBeNull();
  expect(selection()).toMatchObject({ selected: lead.entry.ref, modified: false });

  // Values no preset has: none is selected, and A/B remembers none.
  testState.restore({ version: 1, parameters: { ...lead.expected, treble: 0.1 }, state: {} });
  expect(selection().selected).toBeNull();
  switchCompare('b');
  expect(state.compareOther.get()?.preset).toBeNull();
});

test('boost parameters have the released contract', () => {
  expect(parameters.inputBoost.info).toEqual({
    id: 'inputBoost',
    label: 'Input Boost',
    access: 'automatable',
    type: 'boolean',
    default: false,
  });
  expect(parameters.boostType.info).toEqual({
    id: 'boostType',
    label: 'Boost Type',
    access: 'automatable',
    type: 'choice',
    default: 'neutral',
    options: [
      { value: 'neutral', label: 'Neutral' },
      { value: 't808', label: 'T808' },
      { value: 'superOd', label: 'Super OD' },
      { value: 'acBoost', label: 'AC Boost' },
      { value: 'trebleBoost', label: 'Treble Boost' },
    ],
  });
  expect(parameters.boostLevel.info).toEqual({
    id: 'boostLevel',
    label: 'Boost Level',
    access: 'automatable',
    type: 'float32',
    unit: 'dB',
    min: 0,
    max: 24,
    step: 0.1,
    default: 12,
  });
});

test('every factory preset clears the boost and restores its type and level', () => {
  for (const parameter of setup) parameter.set(elsewhere(parameter.info) as never);
  switchCompare('b');
  parameters.inputBoost.set(true);
  parameters.boostType.set('acBoost');
  parameters.boostLevel.set(7.4);
  switchCompare('a');
  const other = state.compareOther.get();
  const aroundAmp = setup.map(parameter => parameter.get());

  for (const entry of presets.list()) {
    parameters.inputBoost.set(true);
    parameters.boostType.set('superOd');
    parameters.boostLevel.set(19.7);
    loadPreset(entry);
    expect(parameters.inputBoost.get(), entry.ref.id).toBe(false);
    expect(parameters.boostType.get(), entry.ref.id).toBe('neutral');
    expect(parameters.boostLevel.get(), entry.ref.id).toBe(12);
    expect(setup.map(parameter => parameter.get())).toEqual(aroundAmp);
    expect(state.compareOther.get()).toEqual(other);
  }
});

test('A and B retain independent boost settings through copy and undo', () => {
  const crunch = preset('crunch');
  const lead = preset('lead');
  loadPreset(crunch.entry);
  parameters.inputBoost.set(true);
  parameters.boostType.set('t808');
  parameters.boostLevel.set(17.3);

  // First switch copies A to B without changing the panel.
  switchCompare('b');
  expect(parameters.inputBoost.get()).toBe(true);
  expect(parameters.boostType.get()).toBe('t808');
  expect(parameters.boostLevel.get()).toBe(Math.fround(17.3));

  loadPreset(lead.entry);
  parameters.inputBoost.set(false);
  parameters.boostType.set('trebleBoost');
  parameters.boostLevel.set(0);
  expect(selection()).toMatchObject({ selected: lead.entry.ref, modified: true });

  switchCompare('a');
  expect(parameters.inputBoost.get()).toBe(true);
  expect(parameters.boostType.get()).toBe('t808');
  expect(parameters.boostLevel.get()).toBe(Math.fround(17.3));
  expect(selection()).toMatchObject({ selected: crunch.entry.ref, modified: true });

  switchCompare('b');
  expect(parameters.inputBoost.get()).toBe(false);
  expect(parameters.boostType.get()).toBe('trebleBoost');
  expect(parameters.boostLevel.get()).toBe(0);
  expect(selection()).toMatchObject({ selected: lead.entry.ref, modified: true });

  copyCompare();
  switchCompare('a');
  expect(parameters.inputBoost.get()).toBe(false);
  expect(parameters.boostType.get()).toBe('trebleBoost');
  expect(parameters.boostLevel.get()).toBe(0);
  expect(selection()).toMatchObject({ selected: lead.entry.ref, modified: true });

  // Undo switch, then undo copy: A returns to its T808/17.3 triple.
  history.undo();
  history.undo();
  switchCompare('a');
  expect(parameters.inputBoost.get()).toBe(true);
  expect(parameters.boostType.get()).toBe('t808');
  expect(parameters.boostLevel.get()).toBe(Math.fround(17.3));

  // Undo back to B and redo.
  history.undo();
  expect(state.compareSide.get()).toBe('b');
  expect(parameters.boostType.get()).toBe('trebleBoost');
  expect(parameters.boostLevel.get()).toBe(0);
  history.redo();
  expect(state.compareSide.get()).toBe('a');
  expect(parameters.boostType.get()).toBe('t808');
  expect(parameters.boostLevel.get()).toBe(Math.fround(17.3));
});

test('old parameters default and invalid boost values follow Soundor restoration', () => {
  parameters.inputBoost.set(true);
  parameters.boostType.set('t808');
  parameters.boostLevel.set(20);

  // Missing keys default to Off, Neutral, 12 dB.
  const missing = testState.restore({ version: 1, schema: 1, parameters: { volume: 4 }, state: {} });
  expect(missing.replaced.map(entry => entry.path)).toEqual(
    expect.arrayContaining(['parameters.inputBoost', 'parameters.boostType', 'parameters.boostLevel']),
  );
  expect(parameters.inputBoost.get()).toBe(false);
  expect(parameters.boostType.get()).toBe('neutral');
  expect(parameters.boostLevel.get()).toBe(12);

  // Null, wrong types, unknown/wrong-case choices, wrong-case keys and extra keys.
  const invalid = testState.restore({
    version: 1,
    schema: 2,
    parameters: {
      inputBoost: 'yes',
      boostType: 'T808',
      boostLevel: null,
      InputBoost: true,
      BoostType: 't808',
      BoostLevel: 15,
      extraParam: 1,
    },
    state: {},
  });
  expect(invalid.ignored).toEqual(
    expect.arrayContaining(['parameters.InputBoost', 'parameters.BoostType', 'parameters.BoostLevel', 'parameters.extraParam']),
  );
  expect(invalid.replaced).toEqual(expect.arrayContaining([
    { path: 'parameters.inputBoost', reason: 'wrong type' },
    { path: 'parameters.boostType', reason: 'unknown value' },
    { path: 'parameters.boostLevel', reason: 'wrong type' },
  ]));
  expect(parameters.inputBoost.get()).toBe(false);
  expect(parameters.boostType.get()).toBe('neutral');
  expect(parameters.boostLevel.get()).toBe(12);

  // Clamping below 0, above 24, and snapping off the 0.1 dB step grid.
  const low = testState.restore({ version: 1, schema: 2, parameters: { boostLevel: -5 }, state: {} });
  expect(parameters.boostLevel.get()).toBe(0);
  expect(low.replaced).toContainEqual({ path: 'parameters.boostLevel', reason: 'out of range' });

  const high = testState.restore({ version: 1, schema: 2, parameters: { boostLevel: 30 }, state: {} });
  expect(parameters.boostLevel.get()).toBe(24);
  expect(high.replaced).toContainEqual({ path: 'parameters.boostLevel', reason: 'out of range' });

  const offGrid = testState.restore({ version: 1, schema: 2, parameters: { boostLevel: 12.34 }, state: {} });
  expect(parameters.boostLevel.get()).toBe(Math.fround(12.3));
  expect(offGrid.replaced).toContainEqual({ path: 'parameters.boostLevel', reason: 'off the step grid' });

  // Unsupported document envelopes are rejected without touching active settings.
  parameters.inputBoost.set(true);
  parameters.boostType.set('acBoost');
  parameters.boostLevel.set(15.5);
  for (const bad of [
    '{not json',
    { version: 99, schema: 4, parameters: { inputBoost: false }, state: {} },
    { version: 1, kind: 'preset', schema: 4, name: 'X', parameters: { inputBoost: false } },
  ]) {
    expect(() => testState.restore(bad as never)).toThrow();
    expect(parameters.inputBoost.get()).toBe(true);
    expect(parameters.boostType.get()).toBe('acBoost');
    expect(parameters.boostLevel.get()).toBe(Math.fround(15.5));
  }
});

test('input EQ belongs to every factory panel and Reset', () => {
  for (const parameter of setup) parameter.set(elsewhere(parameter.info) as never);
  switchCompare('b');
  parameters.inEq.set(true);
  parameters.inEqType.set('highShelf');
  parameters.inEqFreq.set(3200);
  parameters.inEqQ.set(3.2);
  parameters.inEqGain.set(7.5);
  parameters.inLowCut.set(220);
  parameters.inHighCut.set(6000);
  parameters.definition.set(5.5);
  switchCompare('a');
  const other = state.compareOther.get();
  const aroundAmp = setup.map(parameter => parameter.get());

  for (const entry of presets.list()) {
    parameters.inEq.set(true);
    parameters.inEqType.set('lowShelf');
    parameters.inEqFreq.set(420);
    parameters.inEqQ.set(2.1);
    parameters.inEqGain.set(-6.4);
    parameters.inLowCut.set(160);
    parameters.inHighCut.set(7500);
    parameters.definition.set(-4.2);

    loadPreset(entry);
    expect(parameters.inEq.get(), entry.ref.id).toBe(false);
    expect(parameters.inEqType.get(), entry.ref.id).toBe('peaking');
    expect(parameters.inEqFreq.get(), entry.ref.id).toBe(1000);
    expect(parameters.inEqQ.get(), entry.ref.id).toBe(Math.fround(0.707));
    expect(parameters.inEqGain.get(), entry.ref.id).toBe(0);
    expect(parameters.inLowCut.get(), entry.ref.id).toBe(20);
    expect(parameters.inHighCut.get(), entry.ref.id).toBe(20000);
    expect(parameters.definition.get(), entry.ref.id).toBe(0);
    expect(setup.map(parameter => parameter.get())).toEqual(aroundAmp);
    expect(state.compareOther.get()).toEqual(other);
  }

  // Exercise Reset, undo and redo on the current side without touching the hidden side.
  parameters.inEq.set(true);
  parameters.inEqType.set('highShelf');
  parameters.inEqFreq.set(4500);
  parameters.inEqQ.set(3.5);
  parameters.inEqGain.set(8.2);
  parameters.inLowCut.set(310);
  parameters.inHighCut.set(4200);
  parameters.definition.set(6.3);
  const beforeReset = values();

  reset();
  expect(parameters.inEq.get()).toBe(false);
  expect(parameters.inEqType.get()).toBe('peaking');
  expect(parameters.inEqFreq.get()).toBe(1000);
  expect(parameters.inEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.inEqGain.get()).toBe(0);
  expect(parameters.inLowCut.get()).toBe(20);
  expect(parameters.inHighCut.get()).toBe(20000);
  expect(parameters.definition.get()).toBe(0);
  expect(state.compareOther.get()).toEqual(other);
  expect(state.compareSide.get()).toBe('a');

  history.undo();
  expect(values()).toEqual(beforeReset);
  expect(state.compareOther.get()).toEqual(other);

  history.redo();
  expect(parameters.inEq.get()).toBe(false);
  expect(parameters.inEqFreq.get()).toBe(1000);
  expect(parameters.inEqQ.get()).toBe(Math.fround(0.707));
  expect(parameters.inHighCut.get()).toBe(20000);
});

test('input EQ survives switch, copy, undo and redo', () => {
  const crunch = preset('crunch');
  const lead = preset('lead');
  const eqA = {
    inEq: true,
    inEqType: 'peaking',
    inEqFreq: 800,
    inEqQ: Math.fround(1.8),
    inEqGain: Math.fround(6.2),
    inLowCut: 300,
    inHighCut: 7000,
    definition: Math.fround(4.5),
  } as const;
  const eqB = {
    inEq: false,
    inEqType: 'lowShelf',
    inEqFreq: 250,
    inEqQ: Math.fround(0.5),
    inEqGain: Math.fround(-5.4),
    inLowCut: 85,
    inHighCut: 4500,
    definition: Math.fround(-6.1),
  } as const;
  const expectedA = { ...eqA, preset: { source: 'factory', id: 'crunch' } as const };
  const expectedB = { ...eqB, preset: { source: 'factory', id: 'lead' } as const };

  function expectActiveEq(expected: typeof expectedA | typeof expectedB) {
    expect(selection()).toMatchObject({ selected: expected.preset, modified: true });
    expect(parameters.inEq.get()).toBe(expected.inEq);
    expect(parameters.inEqType.get()).toBe(expected.inEqType);
    expect(parameters.inEqFreq.get()).toBe(expected.inEqFreq);
    expect(parameters.inEqQ.get()).toBe(expected.inEqQ);
    expect(parameters.inEqGain.get()).toBe(expected.inEqGain);
    expect(parameters.inLowCut.get()).toBe(expected.inLowCut);
    expect(parameters.inHighCut.get()).toBe(expected.inHighCut);
    expect(parameters.definition.get()).toBe(expected.definition);
  }

  loadPreset(crunch.entry);
  parameters.inputBoost.set(true);
  parameters.boostType.set('t808');
  parameters.boostLevel.set(15.5);
  parameters.inEq.set(eqA.inEq);
  parameters.inEqType.set(eqA.inEqType);
  parameters.inEqFreq.set(eqA.inEqFreq);
  parameters.inEqQ.set(eqA.inEqQ);
  parameters.inEqGain.set(eqA.inEqGain);
  parameters.inLowCut.set(eqA.inLowCut);
  parameters.inHighCut.set(eqA.inHighCut);
  parameters.definition.set(eqA.definition);

  // First switch copies A to B without altering any of the eight values.
  switchCompare('b');
  expect(state.compareSide.get()).toBe('b');
  expectActiveEq(expectedA);
  expect(state.compareOther.get()).toMatchObject(expectedA);

  // B has distinct preset, boost and disabled EQ with deliberately stored non-neutral settings.
  loadPreset(lead.entry);
  parameters.inputBoost.set(false);
  parameters.boostType.set('trebleBoost');
  parameters.boostLevel.set(0);
  parameters.inEq.set(eqB.inEq);
  parameters.inEqType.set(eqB.inEqType);
  parameters.inEqFreq.set(eqB.inEqFreq);
  parameters.inEqQ.set(eqB.inEqQ);
  parameters.inEqGain.set(eqB.inEqGain);
  parameters.inLowCut.set(eqB.inLowCut);
  parameters.inHighCut.set(eqB.inHighCut);
  parameters.definition.set(eqB.definition);
  expectActiveEq(expectedB);

  // Switch B -> A -> B, plus undo and redo of the switch.
  switchCompare('a');
  expect(state.compareSide.get()).toBe('a');
  expectActiveEq(expectedA);
  expect(state.compareOther.get()).toMatchObject(expectedB);

  switchCompare('b');
  expect(state.compareSide.get()).toBe('b');
  expectActiveEq(expectedB);
  expect(state.compareOther.get()).toMatchObject(expectedA);

  history.undo();
  expect(state.compareSide.get()).toBe('a');
  expectActiveEq(expectedA);
  expect(state.compareOther.get()).toMatchObject(expectedB);

  history.redo();
  expect(state.compareSide.get()).toBe('b');
  expectActiveEq(expectedB);
  expect(state.compareOther.get()).toMatchObject(expectedA);

  // Copy B -> A, then undo and redo the copy before any other history entry.
  copyCompare();
  expect(history.undoLabel()).toBe('Copy B to A');
  expect(state.compareSide.get()).toBe('b');
  expectActiveEq(expectedB);
  expect(state.compareOther.get()).toMatchObject(expectedB);

  history.undo();
  expect(history.redoLabel()).toBe('Copy B to A');
  expect(state.compareSide.get()).toBe('b');
  expectActiveEq(expectedB);
  expect(state.compareOther.get()).toMatchObject(expectedA);

  history.redo();
  expect(history.undoLabel()).toBe('Copy B to A');
  expect(state.compareSide.get()).toBe('b');
  expectActiveEq(expectedB);
  expect(state.compareOther.get()).toMatchObject(expectedB);

  // Switching to A after redoing the copy loads all eight copied values and B's preset.
  switchCompare('a');
  expect(state.compareSide.get()).toBe('a');
  expectActiveEq(expectedB);
  expect(state.compareOther.get()).toMatchObject(expectedB);

  // Undoing the switch and the copy restores A's original setup behind B.
  history.undo();
  expect(state.compareSide.get()).toBe('b');
  history.undo();
  expect(state.compareOther.get()).toMatchObject(expectedA);
  switchCompare('a');
  expect(state.compareSide.get()).toBe('a');
  expectActiveEq(expectedA);
  expect(state.compareOther.get()).toMatchObject(expectedB);
});

const RELEASED_PARAMETER_IDS = [
  'input', 'volume', 'treble', 'bass', 'mid', 'leadDrive', 'leadMaster', 'master',
  'lead', 'rhythmBright', 'leadBright', 'leadFat',
  'eq', 'eq80', 'eq240', 'eq750', 'eq2200', 'eq6600',
  'output', 'double', 'spread', 'bypass', 'cab', 'oversampling', 'gate',
  'inputBoost', 'boostType', 'boostLevel',
  'inEq', 'inEqType', 'inEqFreq', 'inEqQ', 'inEqGain', 'inLowCut', 'inHighCut', 'definition',
] as const;

const RIGHT_INPUT_IDS = [
  'rightInputBoost', 'rightBoostType', 'rightBoostLevel',
  'rightInEq', 'rightInEqType', 'rightInEqFreq', 'rightInEqQ', 'rightInEqGain',
  'rightInLowCut', 'rightInHighCut', 'rightDefinition',
] as const;

const SETUP_EXCLUSION_IDS = [
  'input', 'gate', 'output', 'cab', 'double', 'spread', 'oversampling', 'bypass',
] as const;

const INPUT_ID_PAIRS = [
  ['inputBoost', 'rightInputBoost'],
  ['boostType', 'rightBoostType'],
  ['boostLevel', 'rightBoostLevel'],
  ['inEq', 'rightInEq'],
  ['inEqType', 'rightInEqType'],
  ['inEqFreq', 'rightInEqFreq'],
  ['inEqQ', 'rightInEqQ'],
  ['inEqGain', 'rightInEqGain'],
  ['inLowCut', 'rightInLowCut'],
  ['inHighCut', 'rightInHighCut'],
  ['definition', 'rightDefinition'],
] as const;

test('the contract contains 47 parameters and 39 panel members', () => {
  const expectedAll = [...RELEASED_PARAMETER_IDS, ...RIGHT_INPUT_IDS];
  const actualAll = Object.keys(parameters);
  expect(actualAll).toHaveLength(47);
  expect(actualAll).toEqual(expectedAll);

  const expectedPanel = expectedAll.filter(
    id => !(SETUP_EXCLUSION_IDS as readonly string[]).includes(id),
  );
  expect(panelIds).toHaveLength(39);
  expect([...panelIds].sort()).toEqual([...expectedPanel].sort());

  for (const excluded of SETUP_EXCLUSION_IDS) {
    expect(actualAll).toContain(excluded);
    expect(panelIds).not.toContain(excluded);
  }
});

test('a captured schema 4 setup contains both complete inputs', () => {
  const crunch = preset('crunch');
  loadPreset(crunch.entry);

  const leftValues = {
    inputBoost: true,
    boostType: 't808',
    boostLevel: Math.fround(17.3),
    inEq: false,
    inEqType: 'lowShelf',
    inEqFreq: 800,
    inEqQ: Math.fround(1.8),
    inEqGain: Math.fround(6.2),
    inLowCut: 300,
    inHighCut: 7000,
    definition: Math.fround(4.5),
  } as const;

  const rightValues = {
    rightInputBoost: false,
    rightBoostType: 'trebleBoost',
    rightBoostLevel: Math.fround(4.5),
    rightInEq: true,
    rightInEqType: 'highShelf',
    rightInEqFreq: 3200,
    rightInEqQ: Math.fround(2.8),
    rightInEqGain: Math.fround(-4.2),
    rightInLowCut: 90,
    rightInHighCut: 12000,
    rightDefinition: Math.fround(-5.4),
  } as const;

  parameters.inputBoost.set(leftValues.inputBoost);
  parameters.boostType.set(leftValues.boostType);
  parameters.boostLevel.set(leftValues.boostLevel);
  parameters.inEq.set(leftValues.inEq);
  parameters.inEqType.set(leftValues.inEqType);
  parameters.inEqFreq.set(leftValues.inEqFreq);
  parameters.inEqQ.set(leftValues.inEqQ);
  parameters.inEqGain.set(leftValues.inEqGain);
  parameters.inLowCut.set(leftValues.inLowCut);
  parameters.inHighCut.set(leftValues.inHighCut);
  parameters.definition.set(leftValues.definition);

  parameters.rightInputBoost.set(rightValues.rightInputBoost);
  parameters.rightBoostType.set(rightValues.rightBoostType);
  parameters.rightBoostLevel.set(rightValues.rightBoostLevel);
  parameters.rightInEq.set(rightValues.rightInEq);
  parameters.rightInEqType.set(rightValues.rightInEqType);
  parameters.rightInEqFreq.set(rightValues.rightInEqFreq);
  parameters.rightInEqQ.set(rightValues.rightInEqQ);
  parameters.rightInEqGain.set(rightValues.rightInEqGain);
  parameters.rightInLowCut.set(rightValues.rightInLowCut);
  parameters.rightInHighCut.set(rightValues.rightInHighCut);
  parameters.rightDefinition.set(rightValues.rightDefinition);

  const snapshot = capture();
  expect(snapshot).toMatchObject({
    ...leftValues,
    ...rightValues,
    preset: { source: 'factory', id: 'crunch' },
  });
});

test('every factory preset declares matching Left and Right inputs', () => {
  const list = presets.list();
  expect(list.map(entry => entry.ref.id)).toEqual([
    'default', 'clean', 'breakup', 'crunch', 'lead', 'scoop', 'panel',
  ]);
  const expectedNeutral = {
    inputBoost: false,
    boostType: 'neutral',
    boostLevel: 12,
    inEq: false,
    inEqType: 'peaking',
    inEqFreq: 1000,
    inEqQ: Math.fround(0.707),
    inEqGain: 0,
    inLowCut: 20,
    inHighCut: 20000,
    definition: 0,
  } as const;

  for (const entry of list) {
    const exported = preset(entry.ref.id).expected;
    for (const [leftId, rightId] of INPUT_ID_PAIRS) {
      expect(leftId in exported, `${entry.ref.id}: ${leftId}`).toBe(true);
      expect(rightId in exported, `${entry.ref.id}: ${rightId}`).toBe(true);
      expect(exported[leftId], `${entry.ref.id}: ${leftId}`).toBe(expectedNeutral[leftId]);
      expect(exported[rightId], `${entry.ref.id}: ${rightId} === ${leftId}`).toBe(exported[leftId]);
    }
  }
  // Existing matched amp values remain unchanged.
  expect(preset('clean').expected).toMatchObject({ volume: 4, lead: false, rhythmBright: true, master: 2.5 });
  expect(preset('lead').expected).toMatchObject({ leadDrive: 7.5, leadFat: true, master: Math.fround(3.1) });
  expect(preset('panel').expected).toMatchObject({ eq: 'out', eq80: 0, eq750: 0, master: Math.fround(3.6) });
});

const leftInput = {
  inputBoost: true, boostType: 't808', boostLevel: Math.fround(17.3),
  inEq: false, inEqType: 'lowShelf', inEqFreq: 800,
  inEqQ: Math.fround(1.8), inEqGain: Math.fround(6.2),
  inLowCut: 300, inHighCut: 7000, definition: 4.5,
} as const;
const rightInput = {
  rightInputBoost: false, rightBoostType: 'trebleBoost', rightBoostLevel: 4.5,
  rightInEq: true, rightInEqType: 'highShelf', rightInEqFreq: 3200,
  rightInEqQ: Math.fround(2.8), rightInEqGain: Math.fround(-4.2),
  rightInLowCut: 90, rightInHighCut: 12000, rightDefinition: Math.fround(-5.4),
} as const;
const inputsA = { ...leftInput, ...rightInput };
const inputsB = {
  inputBoost: false, boostType: 'superOd', boostLevel: 0,
  inEq: true, inEqType: 'highShelf', inEqFreq: 4500,
  inEqQ: Math.fround(0.5), inEqGain: Math.fround(-7.2),
  inLowCut: 75, inHighCut: 4500, definition: Math.fround(-6.1),
  rightInputBoost: true, rightBoostType: 'acBoost', rightBoostLevel: 21,
  rightInEq: false, rightInEqType: 'peaking', rightInEqFreq: 250,
  rightInEqQ: Math.fround(3.2), rightInEqGain: Math.fround(8.4),
  rightInLowCut: 220, rightInHighCut: 6000, rightDefinition: Math.fround(3.4),
} as const;

function setInputs(input: Pick<CompareSnapshot, keyof typeof inputsA>) {
  for (const [id, value] of Object.entries(input)) testParameters.set(id, value);
}

test('every factory preset restores two matching Input sets', () => {
  for (const parameter of setup) testParameters.set(parameter.info.id, elsewhere(parameter.info));
  setInputs(inputsB);
  switchCompare('b');
  const hidden = state.compareOther.get();
  const aroundAmp = setup.map(parameter => parameter.get());
  for (const entry of presets.list()) {
    for (const edited of [inputsA, inputsB]) {
      setInputs(edited);
      loadPreset(entry);
      expectPanel(preset(entry.ref.id).expected);
      for (const [left, right] of INPUT_ID_PAIRS) {
        expect(parameters[left].get()).toBe(parameters[left].info.default);
        expect(parameters[right].get()).toBe(parameters[left].get());
      }
      expect(state.compareOther.get()).toEqual(hidden);
      expect(state.compareSide.get()).toBe('b');
      expect(setup.map(parameter => parameter.get())).toEqual(aroundAmp);
      expect(selection()).toMatchObject({ selected: entry.ref, modified: false });
    }
  }
});

test('A and B keep two independent Input sets each', () => {
  loadPreset(preset('clean').entry);
  setInputs(inputsA);
  const a = capture();
  expect(a).toMatchObject(inputsA);
  switchCompare('b');
  loadPreset(preset('lead').entry);
  setInputs(inputsB);
  const b = capture();
  expect(b).toMatchObject(inputsB);
  for (let repeat = 0; repeat < 3; repeat++) {
    switchCompare('a');
    expect(capture()).toEqual(a);
    expect(state.compareOther.get()).toEqual(b);
    expect(selection()).toMatchObject({ selected: a.preset, modified: true });
    switchCompare('b');
    expect(capture()).toEqual(b);
    expect(state.compareOther.get()).toEqual(a);
    expect(selection()).toMatchObject({ selected: b.preset, modified: true });
  }
  const saved = {
    version: 1, schema: 4, parameters: values(),
    preset: { source: 'factory', id: 'lead', name: preset('lead').entry.name },
    state: { compareSide: state.compareSide.get(), compareOther: state.compareOther.get() },
  } as const;
  reset();
  testState.restore(saved);
  expect(capture()).toEqual(b);
  switchCompare('a');
  expect(capture()).toEqual(a);
});

test('A/B copy undo redo and Reset include both Inputs', () => {
  loadPreset(preset('clean').entry);
  setInputs(inputsA);
  const a = capture();
  expect(a).toMatchObject(inputsA);
  switchCompare('b');
  loadPreset(preset('lead').entry);
  setInputs(inputsB);
  const b = capture();
  expect(b).toMatchObject(inputsB);

  for (const [side, showing, hidden] of [['a', a, b], ['b', b, a]] as const) {
    switchCompare(side);
    expect(capture()).toEqual(showing);
    expect(state.compareOther.get()).toEqual(hidden);
    history.undo();
    expect(capture()).toEqual(hidden);
    expect(state.compareOther.get()).toEqual(showing);
    history.redo();
    expect(capture()).toEqual(showing);
    expect(state.compareOther.get()).toEqual(hidden);

    copyCompare();
    expect(history.undoLabel()).toBe(`Copy ${side.toUpperCase()} to ${side === 'a' ? 'B' : 'A'}`);
    expect(state.compareOther.get()).toEqual(showing);
    history.undo();
    expect(state.compareOther.get()).toEqual(hidden);
    expect(capture()).toEqual(showing);
    history.redo();
    expect(state.compareOther.get()).toEqual(showing);
    history.undo();

    const before = values();
    reset();
    for (const parameter of all) expect(parameter.get(), parameter.info.id).toBe(parameter.info.default);
    expect(state.compareOther.get()).toEqual(hidden);
    expect(state.compareSide.get()).toBe(side);
    history.undo();
    expect(values()).toEqual(before);
    expect(capture()).toEqual(showing);
    expect(state.compareOther.get()).toEqual(hidden);
    history.redo();
    for (const parameter of all) expect(parameter.get(), parameter.info.id).toBe(parameter.info.default);
    expect(state.compareOther.get()).toEqual(hidden);
    history.undo();
  }
});
