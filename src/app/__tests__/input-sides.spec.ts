import { testParameters } from '@soundor/testing-library';
import { history } from 'soundor:history';
import { parameters as p } from 'soundor:parameters';
import { expect, test } from 'vitest';
import { presets } from 'soundor:presets';
import { state } from 'soundor:state';
import { switchCompare } from '../compare';
import { copyInput, inputSides, type InputSide } from '../input-sides';

const left = { inputBoost: false, boostType: 't808', boostLevel: 0, inEq: false, inEqType: 'lowShelf',
  inEqFreq: 800, inEqQ: 0.4, inEqGain: 0, inLowCut: 20, inHighCut: 20000, definition: -4 };
const right = { inputBoost: true, boostType: 'trebleBoost', boostLevel: 18, inEq: true, inEqType: 'highShelf',
  inEqFreq: 4200, inEqQ: 2, inEqGain: -6, inLowCut: 300, inHighCut: 7000, definition: 5 };
const values = () => Object.fromEntries(Object.values(p).map(parameter => [parameter.info.id, parameter.get()]));
const sideValues = (side: InputSide) => Object.fromEntries(Object.entries(inputSides[side]).map(([key, parameter]) => [key, parameter.get()]));
function seed(side: InputSide, fixture: Record<string, string | number | boolean>) {
  for (const [key, parameter] of Object.entries(inputSides[side])) testParameters.set(parameter.info.id, fixture[key]);
}

test('Input bindings contain two complete independent sets', () => {
  const ids = ['inputBoost', 'boostType', 'boostLevel', 'inEq', 'inEqType', 'inEqFreq', 'inEqQ', 'inEqGain', 'inLowCut', 'inHighCut', 'definition'];
  expect(Object.keys(inputSides.left)).toEqual(ids);
  expect(Object.keys(inputSides.right)).toEqual(ids);
  const rightIds = ['rightInputBoost', 'rightBoostType', 'rightBoostLevel', 'rightInEq', 'rightInEqType', 'rightInEqFreq', 'rightInEqQ', 'rightInEqGain', 'rightInLowCut', 'rightInHighCut', 'rightDefinition'];
  expect(Object.values(inputSides.left).map(parameter => parameter.info.id)).toEqual(ids);
  expect(Object.values(inputSides.right).map(parameter => parameter.info.id)).toEqual(rightIds);
  Object.values(inputSides.left).forEach((parameter, index) => {
    const other = Object.values(inputSides.right)[index]!;
    const { id, label, ...domain } = parameter.info;
    const { id: otherId, label: otherLabel, ...otherDomain } = other.info;
    expect(otherId).not.toBe(id);
    expect(otherLabel).toBe(`${label} R`);
    expect(otherDomain).toEqual(domain);
  });
});

test('copy Left to Right is one complete undoable edit', () => {
  switchCompare('b');
  seed('left', left); seed('right', right);
  history.clear();
  const before = values();
  const hidden = state.compareOther.get();
  const source = sideValues('left');
  const previous = sideValues('right');
  copyInput('left');
  expect(sideValues('right')).toEqual(source);
  expect(sideValues('left')).toEqual(source);
  const changed = new Set<string>(Object.values(inputSides.right).map(parameter => parameter.info.id));
  for (const [id, value] of Object.entries(before)) if (!changed.has(id)) expect(values()[id]).toEqual(value);
  expect(state.compareOther.get()).toEqual(hidden);
  expect(history.undoLabel()).toBe('Copy L to R');
  history.undo();
  expect(values()).toEqual(before);
  expect(sideValues('right')).toEqual(previous);
  expect(history.canUndo()).toBe(false);
  history.redo();
  expect(sideValues('right')).toEqual(source);
});

test('copy Right to Left is independent of the selected side', () => {
  for (const double of [false, true]) {
    testParameters.set('double', double);
    seed('left', left); seed('right', right);
    history.clear();
    const source = sideValues('right');
    const before = values();
    const hidden = state.compareOther.get();
    copyInput('right');
    expect(sideValues('left')).toEqual(source);
    expect(sideValues('right')).toEqual(source);
    const changed = new Set<string>(Object.values(inputSides.left).map(parameter => parameter.info.id));
    for (const [id, value] of Object.entries(before)) if (!changed.has(id)) expect(values()[id]).toEqual(value);
    expect(state.compareOther.get()).toEqual(hidden);
    expect(history.undoLabel()).toBe('Copy R to L');
    history.undo(); expect(values()).toEqual(before);
    history.redo(); expect(sideValues('left')).toEqual(source);
  }
});

test('copying equal inputs preserves History', () => {
  p.treble.set(7, { history: { label: 'Existing edit' } });
  const before = history.snapshot();
  const preset = presets.getSnapshot();
  copyInput('left'); copyInput('right');
  expect(history.snapshot()).toEqual(before);
  expect(presets.getSnapshot()).toEqual(preset);
});

test('failed input copy does not publish a partial destination', () => {
  seed('left', left); seed('right', right);
  history.clear();
  const before = values();
  const hidden = state.compareOther.get();
  const published: unknown[] = [];
  const unsubscribe = p.rightBoostLevel.subscribe(() => published.push(values()));
  p.rightDefinition.beginGesture({ history: true });
  try {
    expect(() => copyInput('left')).toThrow(/History gesture/);
    expect(values()).toEqual(before);
    expect(state.compareOther.get()).toEqual(hidden);
    expect(history.canUndo()).toBe(false);
    expect(published).toEqual([]);
  } finally {
    p.rightDefinition.endGesture(); unsubscribe();
  }
});

test('History stages complete synchronous edits and rejects a conflicting write atomically', () => {
  testParameters.set('rightDefinition', 3);
  p.rightDefinition.beginGesture({ history: true });
  try {
    expect(() => history.transaction('Probe input copy', () => {
      p.rightBoostLevel.set(0);
      p.rightDefinition.set(0);
    })).toThrow(/History gesture/);
    expect(p.rightBoostLevel.get()).toBe(12);
    expect(p.rightDefinition.get()).toBe(3);
    expect(history.canUndo()).toBe(false);
  } finally {
    p.rightDefinition.endGesture();
  }
});
